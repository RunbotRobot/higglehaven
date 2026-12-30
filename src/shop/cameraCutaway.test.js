import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyCameraCutaway, cameraCutawayState, CAMERA_CUT_DEPTH_M, CAMERA_CUT_DEPTH_UNIFORM, patchCameraCutawayShader, setCameraCutaway,
} from './cameraCutaway.js';

const fragment = '#include <common>\nvarying vec3 vViewPosition;\nvoid main() {\n  #include <clipping_planes_fragment>\n}';
const vertex = '#include <common>\nvoid main() {\n  #include <begin_vertex>\n  #include <project_vertex>\n}';
// What three.js hands onBeforeCompile for a material: its real chunks. A basic (unlit) material has no vViewPosition.
const realShader = (name) => ({ vertexShader: THREE.ShaderLib[name].vertexShader, fragmentShader: THREE.ShaderLib[name].fragmentShader, uniforms: {} });

describe('the camera cut-away (#6051)', () => {
  it('drops fragments in the cone right after the clipping step, by shared uniforms', () => {
    const shader = { vertexShader: vertex, fragmentShader: fragment, uniforms: {} };
    expect(patchCameraCutawayShader(shader)).toBe(true);
    expect(shader.uniforms[CAMERA_CUT_DEPTH_UNIFORM]).toBeDefined();
    expect(shader.fragmentShader).toMatch(/uniform float uCamCutDepth;/);
    expect(shader.fragmentShader.indexOf('clipping_planes_fragment')).toBeLessThan(shader.fragmentShader.indexOf('discard'));
  });
  it('cuts an unlit material too: the owner\'s Brick is one, and its wall was the one thing the first cut-away never cut', () => {
    for (const name of ['basic', 'standard', 'lambert', 'phong', 'physical']) {
      const shader = realShader(name);
      expect(patchCameraCutawayShader(shader), name).toBe(true);
      // The cut reads a varying of its own, set from the position every vertex shader computes, and never vViewPosition,
      // which the basic shader does not have.
      expect(shader.vertexShader, name).toMatch(/varying vec3 vCamCutView;/);
      expect(shader.vertexShader, name).toMatch(/#include <project_vertex>\n {2}vCamCutView = -mvPosition\.xyz;/);
      expect(shader.fragmentShader, name).toMatch(/varying vec3 vCamCutView;/);
      expect(shader.fragmentShader.slice(shader.fragmentShader.indexOf('uCamCutDepth > 0.0')), name).not.toMatch(/vViewPosition\.(z|xy)/);
    }
    expect(THREE.ShaderLib.basic.fragmentShader).not.toMatch(/varying vec3 vViewPosition/); // why it matters
  });
  it('leaves a shader without the steps it hangs on whole', () => {
    const custom = { vertexShader: 'void main() { gl_Position = vec4(0.0); }', fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }', uniforms: {} };
    expect(patchCameraCutawayShader(custom)).toBe(false);
    expect(custom.fragmentShader).not.toMatch(/discard/);
    expect(patchCameraCutawayShader({ fragmentShader: fragment, uniforms: {} })).toBe(false); // no vertex shader to carry the position
  });
  it('patches each material once, chains an earlier patch and is switched by a number', () => {
    const material = new THREE.MeshStandardMaterial();
    let earlier = 0;
    material.onBeforeCompile = () => { earlier += 1; };
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    applyCameraCutaway(root);
    applyCameraCutaway(root);
    const shader = { vertexShader: vertex, fragmentShader: fragment, uniforms: {} };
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
