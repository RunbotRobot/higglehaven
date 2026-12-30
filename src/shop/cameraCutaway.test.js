import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyCameraCutaway, cameraCutawayState, CAMERA_CUT_DEPTH_M, CAMERA_CUT_DEPTH_UNIFORM, patchCameraCutawayShader, setCameraCutaway,
} from './cameraCutaway.js';

const fragment = '#include <common>\nvarying vec3 vViewPosition;\nvoid main() {\n  #include <clipping_planes_fragment>\n}';

describe('the camera cut-away (#6051)', () => {
  it('drops fragments in the cone right after the clipping step, by shared uniforms', () => {
    const shader = { fragmentShader: fragment, uniforms: {} };
    expect(patchCameraCutawayShader(shader)).toBe(true);
    expect(shader.uniforms[CAMERA_CUT_DEPTH_UNIFORM]).toBeDefined();
    expect(shader.fragmentShader).toMatch(/uniform float uCamCutDepth;/);
    expect(shader.fragmentShader.indexOf('clipping_planes_fragment')).toBeLessThan(shader.fragmentShader.indexOf('discard'));
  });
  it('leaves a shader without the view position (a basic material) whole', () => {
    const shader = { fragmentShader: '#include <common>\nvoid main() {\n  #include <clipping_planes_fragment>\n}', uniforms: {} };
    expect(patchCameraCutawayShader(shader)).toBe(false);
    expect(shader.fragmentShader).not.toMatch(/discard/);
  });
  it('patches each material once, chains an earlier patch and is switched by a number', () => {
    const material = new THREE.MeshStandardMaterial();
    let earlier = 0;
    material.onBeforeCompile = () => { earlier += 1; };
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    applyCameraCutaway(root);
    applyCameraCutaway(root);
    const shader = { fragmentShader: fragment, uniforms: {} };
    material.onBeforeCompile(shader, null);
    expect(earlier).toBe(1);
    const version = material.version;
    setCameraCutaway(true);
    expect(shader.uniforms[CAMERA_CUT_DEPTH_UNIFORM].value).toBe(CAMERA_CUT_DEPTH_M);
    setCameraCutaway(false);
    expect(cameraCutawayState().depthM).toBe(0);
    expect(material.version).toBe(version);
    expect(material.customProgramCacheKey()).toMatch(/camera-cutaway$/);
  });
});
