// #5767: the sky environment a metal surface reflects. The colour function is pure; the mount fails open without a renderer that can bake.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { lightModelMetal, ENVIRONMENT_BAKE_SIZE } from './productEnvironment.js';
import { skyEnvironmentColor, mountProductEnvironment, mountProductEnvironmentForModel, unmountProductEnvironment, hasMetalSurface, isMetalMaterial, applyMetalEnvironment, productEnvironmentTexture, PRODUCT_ENVIRONMENT_INTENSITY, SKY_ENVIRONMENT, AMBIENT_GIVEN_UP } from './productEnvironment.js';

describe('the sky environment', () => {
  it('is the world sky overhead, a pale haze at the horizon and grass below', () => {
    const up = skyEnvironmentColor(1);
    const horizon = skyEnvironmentColor(0);
    const down = skyEnvironmentColor(-1);
    expect(up.getHex()).toBe(new THREE.Color(SKY_ENVIRONMENT.top).getHex());
    expect(horizon.getHex()).toBe(new THREE.Color(SKY_ENVIRONMENT.horizon).getHex());
    expect(down.getHex()).toBe(new THREE.Color(SKY_ENVIRONMENT.ground).getHex());
  });
  it('goes from haze to sky as the direction rises, and clamps outside -1..1', () => {
    expect(skyEnvironmentColor(0.5).b).toBeLessThanOrEqual(1);
    expect(skyEnvironmentColor(2).getHex()).toBe(skyEnvironmentColor(1).getHex());
    expect(skyEnvironmentColor(-2).getHex()).toBe(skyEnvironmentColor(-1).getHex());
  });
});

describe('mounting it on a scene', () => {
  it('fails open: a renderer that cannot bake leaves the scene and its ambient light exactly as they were', () => {
    const scene = new THREE.Scene();
    const ambient = new THREE.AmbientLight(0xffffff, 0.9);
    expect(productEnvironmentTexture(null)).toBe(null);
    expect(productEnvironmentTexture({})).toBe(null);
    expect(mountProductEnvironment(scene, {}, { ambient })).toBe(false);
    expect(scene.environment).toBe(null);
    expect(ambient.intensity).toBe(0.9);
  });
  it('lowers the ambient light once when it takes, and not again on a second mount', () => {
    const scene = new THREE.Scene();
    const ambient = new THREE.AmbientLight(0xffffff, 0.8);
    const texture = new THREE.Texture();
    const renderer = { getContext() {} };
    const Fake = function Fake() { return { fromScene: () => ({ texture }), dispose() {} }; };
    expect(mountProductEnvironment(scene, renderer, { ambient, Generator: Fake })).toBe(true);
    expect(scene.environment).toBe(texture);
    expect(ambient.intensity).toBeCloseTo(0.8 * (1 - AMBIENT_GIVEN_UP), 6);
    mountProductEnvironment(scene, renderer, { ambient, Generator: Fake });
    expect(ambient.intensity).toBeCloseTo(0.8 * (1 - AMBIENT_GIVEN_UP), 6);
  });
});

const meshOf = (material) => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);

describe('only a product with metal gets the environment', () => {
  it('reads a scalar metalness, a metalness map with a factor, and ignores a plain surface', () => {
    const group = (...meshes) => { const g = new THREE.Group(); meshes.forEach((m) => g.add(m)); return g; };
    expect(hasMetalSurface(group(meshOf(new THREE.MeshStandardMaterial({ metalness: 0 }))))).toBe(false);
    expect(hasMetalSurface(group(meshOf(new THREE.MeshStandardMaterial({ metalness: 0.2 }))))).toBe(false);
    expect(hasMetalSurface(group(meshOf(new THREE.MeshStandardMaterial({ metalness: 1 }))))).toBe(true);
    const mapped = new THREE.MeshStandardMaterial({ metalness: 1 });
    mapped.metalnessMap = new THREE.Texture();
    expect(hasMetalSurface(group(meshOf(mapped)))).toBe(true);
    mapped.metalness = 0;
    expect(hasMetalSurface(group(meshOf(mapped)))).toBe(false);
    expect(hasMetalSurface(group(meshOf(new THREE.MeshStandardMaterial({ metalness: 0 })), meshOf([new THREE.MeshStandardMaterial({ metalness: 0 }), new THREE.MeshStandardMaterial({ metalness: 0.9 })])))).toBe(true);
  });
  it('does not bake for a product without metal (a renderer that would throw is never asked) and takes a previous mount off', () => {
    const scene = new THREE.Scene();
    const ambient = new THREE.AmbientLight(0xffffff, 0.8);
    const metal = new THREE.Group(); metal.add(meshOf(new THREE.MeshStandardMaterial({ metalness: 1 })));
    const plain = new THREE.Group(); plain.add(meshOf(new THREE.MeshStandardMaterial({ metalness: 0 })));
    const texture = new THREE.Texture();
    const Fake = function Fake() { return { fromScene: () => ({ texture }), dispose() {} }; };
    const renderer = { getContext() {} };
    expect(mountProductEnvironmentForModel(scene, renderer, metal, { ambient, Generator: Fake })).toBe(true);
    expect(scene.environment).toBe(texture);
    expect(mountProductEnvironmentForModel(scene, renderer, plain, { ambient, Generator: Fake })).toBe(false);
    expect(scene.environment).toBe(null);
    expect(ambient.intensity).toBeCloseTo(0.8, 6);
    unmountProductEnvironment(scene, { ambient });
    expect(ambient.intensity).toBeCloseTo(0.8, 6);
  });
});

describe('the world scene: the environment on a product\'s metal materials only', () => {
  const group = (...meshes) => { const g = new THREE.Group(); meshes.forEach((m) => g.add(m)); return g; };
  it('lights the metal materials of a model and leaves every other material exactly as it was', () => {
    const texture = new THREE.Texture();
    const metal = new THREE.MeshStandardMaterial({ metalness: 1 });
    const mapped = new THREE.MeshStandardMaterial({ metalness: 1 });
    mapped.metalnessMap = new THREE.Texture();
    const plain = new THREE.MeshStandardMaterial({ metalness: 0 });
    const unlit = new THREE.MeshBasicMaterial();
    const farVersion = new THREE.MeshLambertMaterial({ vertexColors: true });
    const model = group(meshOf(metal), meshOf([plain, mapped]), meshOf(unlit), meshOf(farVersion));
    expect(applyMetalEnvironment(model, texture)).toBe(2);
    expect(metal.envMap).toBe(texture);
    expect(metal.envMapIntensity).toBe(PRODUCT_ENVIRONMENT_INTENSITY);
    expect(mapped.envMap).toBe(texture);
    expect(plain.envMap).toBe(null);
    expect(plain.envMapIntensity).toBe(1);
    expect(unlit.envMap).toBe(null);
    expect(farVersion.envMap).toBe(null);
  });
  it('fails open with no texture, and a second call changes nothing', () => {
    const metal = new THREE.MeshStandardMaterial({ metalness: 1 });
    const model = group(meshOf(metal));
    expect(applyMetalEnvironment(model, null)).toBe(0);
    expect(metal.envMap).toBe(null);
    const texture = new THREE.Texture();
    applyMetalEnvironment(model, texture, { intensity: 0.4 });
    const version = metal.version;
    expect(applyMetalEnvironment(model, texture, { intensity: 0.4 })).toBe(1);
    expect(metal.version).toBe(version); // not marked for a recompile again
    expect(metal.envMapIntensity).toBe(0.4);
  });
  it('a copy of a lit material keeps the environment (a placement, a fade\'s dissolve copy)', () => {
    const texture = new THREE.Texture();
    const metal = new THREE.MeshStandardMaterial({ metalness: 0.9 });
    applyMetalEnvironment(group(meshOf(metal)), texture);
    const copy = metal.clone();
    expect(copy.envMap).toBe(texture);
    expect(copy.envMapIntensity).toBe(PRODUCT_ENVIRONMENT_INTENSITY);
    expect(isMetalMaterial(copy)).toBe(true);
  });
});

describe('a worn avatar: a model drawn only as itself takes the sky on its metal when it is loaded (#5767)', () => {
  const avatarOf = (...materials) => { const g = new THREE.Group(); materials.forEach((m) => g.add(meshOf(m))); return g; };
  // A generator that records what it was asked for and answers one texture.
  const recording = () => {
    const asked = [];
    const texture = new THREE.Texture();
    const Generator = function Generator() { return { fromScene: (...args) => { asked.push(args); return { texture }; }, dispose() {} }; };
    return { asked, texture, Generator };
  };
  it('lights the metal and nothing else, with a small bake made once for the renderer and marked as shared', () => {
    const { asked, texture, Generator } = recording();
    const renderer = { getContext() {} };
    const armour = new THREE.MeshStandardMaterial({ metalness: 1 });
    armour.metalnessMap = new THREE.Texture();
    const cloth = new THREE.MeshStandardMaterial({ metalness: 0 });
    expect(lightModelMetal(avatarOf(armour, cloth), renderer, { Generator })).toBe(1);
    expect(armour.envMap).toBe(texture);
    expect(armour.envMapIntensity).toBe(PRODUCT_ENVIRONMENT_INTENSITY);
    expect(cloth.envMap).toBe(null);
    expect(asked).toHaveLength(1);
    expect(ENVIRONMENT_BAKE_SIZE).toBe(64);
    expect(asked[0][4]).toEqual({ size: 64 }); // a smooth sky needs no more; the default 256 stalls four times as long
    expect(texture.userData.sharedEnvironment).toBe(true);
    // A second avatar on the same renderer shares the bake.
    const other = new THREE.MeshStandardMaterial({ metalness: 0.9 });
    expect(lightModelMetal(avatarOf(other), renderer, { Generator })).toBe(1);
    expect(other.envMap).toBe(texture);
    expect(asked).toHaveLength(1);
  });
  it('an avatar with no metal never asks for the bake and is left exactly as it was', () => {
    const Throws = function Throws() { throw new Error('a bake was asked for'); };
    const cloth = new THREE.MeshStandardMaterial({ metalness: 0 });
    const version = cloth.version;
    expect(lightModelMetal(avatarOf(cloth), { getContext() {} }, { Generator: Throws })).toBe(0);
    expect(cloth.envMap).toBe(null);
    expect(cloth.version).toBe(version);
  });
  it('fails open: no model, no renderer, or a renderer that cannot bake lights nothing and throws nothing', () => {
    const Throws = function Throws() { throw new Error('cannot bake here'); };
    const armour = new THREE.MeshStandardMaterial({ metalness: 1 });
    expect(lightModelMetal(null, { getContext() {} })).toBe(0);
    expect(lightModelMetal(avatarOf(armour), null)).toBe(0);
    expect(lightModelMetal(avatarOf(armour), { getContext() {} }, { Generator: Throws })).toBe(0);
    expect(armour.envMap).toBe(null);
  });
});
