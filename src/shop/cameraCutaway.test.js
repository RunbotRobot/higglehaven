import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyCameraCutaway, cameraCutawayState, CAMERA_CUT_DEPTH_M, CAMERA_CUT_DEPTH_UNIFORM, CAMERA_CUT_UP_UNIFORM, CAMERA_CUT_FLOOR_UNIFORM,
  CAMERA_CUT_FLOOR_MARGIN_M, cameraCutawayHides, patchCameraCutawayShader, setCameraCutaway, withoutCameraCutaway,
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
  it('reaches the avatar\'s back, and never cuts what stands at the avatar\'s feet or below', () => {
    // The avatar's middle is 4.2 m from the camera: a wall half a metre behind its back is inside the cut, the avatar is not.
    expect(CAMERA_CUT_DEPTH_M).toBeGreaterThanOrEqual(3.9);
    expect(CAMERA_CUT_DEPTH_M).toBeLessThan(4.2);
    const shader = realShader('basic');
    patchCameraCutawayShader(shader);
    expect(shader.fragmentShader).toMatch(/uniform vec4 uCamCutUp;/);
    expect(shader.fragmentShader).toMatch(/smoothstep\(uCamCutFloor, uCamCutFloor \+ 0\.25, camCutHeight\)/);
    // A camera 5 m up, looking level along +y with z up: its world matrix's third row gives a point's height.
    const camera = new THREE.PerspectiveCamera();
    camera.up.set(0, 0, 1);
    camera.position.set(3, -7, 5);
    camera.lookAt(3, 10, 5);
    camera.updateMatrixWorld();
    setCameraCutaway(true, { cameraWorldElements: camera.matrixWorld.elements, feetZ: 2 });
    const up = shader.uniforms[CAMERA_CUT_UP_UNIFORM].value;
    const heightOf = (world) => {
      const view = world.clone().applyMatrix4(camera.matrixWorldInverse); // what mvPosition holds; the varying carries its negative
      return up[0] * view.x + up[1] * view.y + up[2] * view.z + up[3];
    };
    expect(heightOf(new THREE.Vector3(3, 0, 1.25))).toBeCloseTo(1.25);
    expect(heightOf(new THREE.Vector3(-4, 2, 9))).toBeCloseTo(9);
    expect(shader.uniforms[CAMERA_CUT_FLOOR_UNIFORM].value).toBeCloseTo(2 + CAMERA_CUT_FLOOR_MARGIN_M);
    expect(cameraCutawayState().floorZ).toBeCloseTo(2 + CAMERA_CUT_FLOOR_MARGIN_M);
    setCameraCutaway(false);
    expect(cameraCutawayState().floorZ).toBeNull();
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
  it('lets a tap through what it is not drawing, and nothing else', () => {
    // The camera 1.6 m up at y = -4.2, looking level along +y at an avatar standing at the origin with its feet at z = 0.
    const camera = new THREE.PerspectiveCamera();
    camera.up.set(0, 0, 1);
    camera.position.set(0, -4.2, 1.6);
    camera.lookAt(0, 10, 1.6);
    camera.updateMatrixWorld();
    const inverse = camera.matrixWorldInverse.elements;
    const hides = (x, y, z) => cameraCutawayHides(new THREE.Vector3(x, y, z), inverse);
    setCameraCutaway(true, { cameraWorldElements: camera.matrixWorld.elements, feetZ: 0 });
    expect(hides(0, -1.5, 1.4)).toBe(true); // a wall 1.5 m behind the avatar, at chest height: not drawn, so not tapped
    expect(hides(0, -0.7, 1.0)).toBe(true); // and one right at its back
    expect(hides(0, -1.5, 0.1)).toBe(false); // the foot of that wall is drawn (nothing at the feet or below is cut)
    expect(hides(3, -1.5, 1.4)).toBe(false); // the same wall off to the side, outside the cone
    expect(hides(0, 0.5, 1.4)).toBe(false); // what stands past the avatar
    expect(hides(0, 6, 1.4)).toBe(false); // a wall ahead
    setCameraCutaway(false);
    expect(hides(0, -1.5, 1.4)).toBe(false); // in flight nothing is cut, so every tap lands
  });
  it('is off for a draw made by another camera, and back as it was afterwards', () => {
    setCameraCutaway(true, { feetZ: 0 });
    expect(cameraCutawayState().depthM).toBe(CAMERA_CUT_DEPTH_M);
    const seen = withoutCameraCutaway(() => cameraCutawayState().depthM);
    expect(seen).toBe(0); // the product card's turning view draws here: nothing of the product is dropped
    expect(cameraCutawayState().depthM).toBe(CAMERA_CUT_DEPTH_M);
    expect(() => withoutCameraCutaway(() => { throw new Error('the draw failed'); })).toThrow('the draw failed');
    expect(cameraCutawayState().depthM).toBe(CAMERA_CUT_DEPTH_M); // restored even then
    setCameraCutaway(false);
    expect(withoutCameraCutaway(() => cameraCutawayState().depthM)).toBe(0);
    expect(cameraCutawayState().depthM).toBe(0); // and it does not switch on what was off
  });
});
