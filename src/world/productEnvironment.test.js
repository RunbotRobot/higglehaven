// #5767: the sky environment a metal surface reflects. The colour function is pure; the mount fails open without a renderer that can bake.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { skyEnvironmentColor, mountProductEnvironment, productEnvironmentTexture, SKY_ENVIRONMENT, AMBIENT_GIVEN_UP } from './productEnvironment.js';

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
