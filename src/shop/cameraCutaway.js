// #6051: with a wall close behind the avatar the follow camera (4.2 m back) stands on the far side of it and looks
// through it: the bricks between the camera and the avatar fill the screen and hide the person. The owner's rule for the
// rig ("At the world's edge the avatar and the camera both stay inside, and the distance between them never changes")
// rules out swinging the camera in, so the rig stays as it is and what stands between the camera and the avatar is not
// drawn: a cone from the camera toward the avatar, ending a little short of the avatar, in which a placed product's
// fragments are dropped (dithered at the cone's edge and at its far end, so no hard line is drawn).
//
// It is patched where a placement's materials are made (instantiateScene in src/world/models.js), the same place as the
// ship dim (src/shop/shipDim.js) and for the same reason: loose placements, the instanced batches and their mid and far
// sets and the far view all draw the materials made there. The arrival dissolve and the tier cross-fade clone a material
// and chain its `onBeforeCompile` and program key, so they keep the cut-away. Nothing is recompiled to switch it: it is
// two numbers shared by every material, set once a frame by the Shop camera (setCameraCutaway). Ground, sky, people
// and the avatar are not placed products and are never cut.
//
// Imports only three.js, so it runs in the unit-test pool.

export const CAMERA_CUT_DEPTH_UNIFORM = 'uCamCutDepth';
export const CAMERA_CUT_SLOPE_UNIFORM = 'uCamCutSlope';

// The cone: how far from the camera it reaches and its half-angle as a ratio of sideways to forward distance (the
// avatar's head to feet, 1.7 m seen from 4.2 m, is about 0.4).
//
// The depth is 4.0 m: the avatar's middle stands 4.2 m out, so its back is about there, and everything from the camera
// to the avatar's back is cut. It was 3.4 m at first, to leave a wall just behind the avatar's back alone; seen on the
// owner's brick wall, a wall 1 m behind the avatar was then only half cut and veiled the person, and a wall nearer than
// 0.8 m hid them, which is the case a person backing into a corner of a room meets. The cut fades out over its last 0.3 m.
//
// What kept the first cone short was the floor: a cone that reaches the avatar is wide enough there to touch the ground,
// and would bite a hole in a floor behind the avatar's feet. So nothing at or below the avatar's feet is ever cut
// (CAMERA_CUT_FLOOR_MARGIN_M above them, fading in over CAMERA_CUT_FLOOR_FADE_M): a floor, a kerb and the foot of a wall stay.
export const CAMERA_CUT_DEPTH_M = 4.0;
export const CAMERA_CUT_DEPTH_FADE_M = 0.3;
export const CAMERA_CUT_SLOPE = 0.45;
export const CAMERA_CUT_FLOOR_MARGIN_M = 0.15;
export const CAMERA_CUT_FLOOR_FADE_M = 0.25;
export const CAMERA_CUT_UP_UNIFORM = 'uCamCutUp';
export const CAMERA_CUT_FLOOR_UNIFORM = 'uCamCutFloor';

const depthUniform = { value: 0 }; // 0 = off
const slopeUniform = { value: CAMERA_CUT_SLOPE };
// The world's height (z) of a point from where it stands before the camera: dot(up.xyz, view position) + up.w. It is the
// third row of the camera's world matrix, set each frame with the height below which nothing is cut.
const upUniform = { value: [0, 0, 1, 0] };
const floorUniform = { value: -1e9 };

// Called once a frame by the Shop camera, after it has taken its place: on while walking, off in flight (the camera is
// far above what is built). `cameraWorldElements` is the camera's matrixWorld.elements and `feetZ` the height the avatar
// stands at; with neither, nothing is held back by the floor rule.
export function setCameraCutaway(active, { cameraWorldElements = null, feetZ = null } = {}) {
  depthUniform.value = active ? CAMERA_CUT_DEPTH_M : 0;
  if (cameraWorldElements) {
    const e = cameraWorldElements;
    upUniform.value[0] = e[2]; upUniform.value[1] = e[6]; upUniform.value[2] = e[10]; upUniform.value[3] = e[14];
  }
  floorUniform.value = Number.isFinite(feetZ) ? feetZ + CAMERA_CUT_FLOOR_MARGIN_M : -1e9;
}

// The cut-away is for the Shop camera alone, and its numbers are shared by every placed product's material. Anything else that
// draws a product with a camera of its own (the product card's turning view, which stands a few centimetres from the product:
// well inside the cone, so the whole product was dropped and the card showed only its fog while the person was on the ground)
// draws it through this: the cut is off for that draw and back as it was afterwards, whatever the draw does.
export function withoutCameraCutaway(draw) {
  const held = depthUniform.value;
  depthUniform.value = 0;
  try {
    return draw();
  } finally {
    depthUniform.value = held;
  }
}

// For the e2e and the unit tests: what the page holds now.
export function cameraCutawayState() {
  return { depthM: depthUniform.value, slope: slopeUniform.value, floorZ: floorUniform.value > -1e8 ? floorUniform.value : null, up: [...upUniform.value] };
}

// A tap goes through what the cut-away leaves undrawn: a wall the camera looks through must not answer a tap meant for
// what is seen behind it (its product's card would open for something the person cannot see). `point` is where a tap's
// ray met a placed product, in the world; `viewInverseElements` is the camera's matrixWorldInverse.elements. True where
// more than half of the fragments there are dropped, by the same three measures as the shader below.
const smooth = (edge0, edge1, x) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};
export function cameraCutawayHides(point, viewInverseElements) {
  const depth = depthUniform.value;
  if (!(depth > 0) || !point || !viewInverseElements) return false;
  const e = viewInverseElements;
  const vx = e[0] * point.x + e[4] * point.y + e[8] * point.z + e[12];
  const vy = e[1] * point.x + e[5] * point.y + e[9] * point.z + e[13];
  const ahead = -(e[2] * point.x + e[6] * point.y + e[10] * point.z + e[14]);
  const side = Math.hypot(vx, vy) / Math.max(ahead, 0.05);
  const slope = slopeUniform.value;
  const inside = (1 - smooth(slope * 0.65, slope, side))
    * (1 - smooth(depth - CAMERA_CUT_DEPTH_FADE_M, depth, ahead))
    * smooth(floorUniform.value, floorUniform.value + CAMERA_CUT_FLOOR_FADE_M, point.z);
  return inside > 0.5;
}

// Where the fragment stands from the camera, carried from the vertex shader in a varying of the cut-away's own. Every
// material's vertex shader computes `mvPosition` in <project_vertex> (instancing included), but only the lit ones pass it
// on as `vViewPosition`: an unlit material (three.js's basic shader, which is what a model marked KHR_materials_unlit
// loads as) does not, and the first cut-away left those whole. The owner's Brick is unlit, so the wall the issue was
// filed about was the one thing never cut.
const CUT_VARYING = 'vCamCutView';

// The fragment is dropped when the dithering noise is below how far inside the cut it stands: 1 at the cone's axis,
// falling to 0 across the outer third of the cone, across the last CAMERA_CUT_DEPTH_FADE_M of the depth, and down to the
// floor (nothing at the avatar's feet or below).
const CUT_DISCARD = `
  if (${CAMERA_CUT_DEPTH_UNIFORM} > 0.0) {
    float camCutZ = ${CUT_VARYING}.z;
    float camCutSide = length(${CUT_VARYING}.xy) / max(camCutZ, 0.05);
    float camCutHeight = dot(${CAMERA_CUT_UP_UNIFORM}.xyz, -${CUT_VARYING}) + ${CAMERA_CUT_UP_UNIFORM}.w;
    float camCutIn = (1.0 - smoothstep(${CAMERA_CUT_SLOPE_UNIFORM} * 0.65, ${CAMERA_CUT_SLOPE_UNIFORM}, camCutSide))
      * (1.0 - smoothstep(${CAMERA_CUT_DEPTH_UNIFORM} - ${CAMERA_CUT_DEPTH_FADE_M.toFixed(2)}, ${CAMERA_CUT_DEPTH_UNIFORM}, camCutZ))
      * smoothstep(${CAMERA_CUT_FLOOR_UNIFORM}, ${CAMERA_CUT_FLOOR_UNIFORM} + ${CAMERA_CUT_FLOOR_FADE_M.toFixed(2)}, camCutHeight);
    if (camCutIn > fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
  }
`;

// Patches a shader, vertex and fragment; false (nothing changed) for one that lacks the steps the cut hangs on (a
// custom ShaderMaterial, say), which stays whole. The standard, physical, phong, lambert and basic shaders all have them.
export function patchCameraCutawayShader(shader) {
  const fragment = shader.fragmentShader;
  const vertex = shader.vertexShader;
  if (typeof fragment !== 'string' || typeof vertex !== 'string') return false;
  if (!fragment.includes('#include <common>') || !fragment.includes('#include <clipping_planes_fragment>')
    || !vertex.includes('#include <common>') || !vertex.includes('#include <project_vertex>')) return false;
  shader.uniforms[CAMERA_CUT_DEPTH_UNIFORM] = depthUniform;
  shader.uniforms[CAMERA_CUT_SLOPE_UNIFORM] = slopeUniform;
  shader.uniforms[CAMERA_CUT_UP_UNIFORM] = upUniform;
  shader.uniforms[CAMERA_CUT_FLOOR_UNIFORM] = floorUniform;
  shader.vertexShader = vertex
    .replace('#include <common>', `#include <common>\nvarying vec3 ${CUT_VARYING};`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n  ${CUT_VARYING} = -mvPosition.xyz;`);
  shader.fragmentShader = fragment
    .replace('#include <common>', `#include <common>\nuniform float ${CAMERA_CUT_DEPTH_UNIFORM};\nuniform float ${CAMERA_CUT_SLOPE_UNIFORM};\nuniform vec4 ${CAMERA_CUT_UP_UNIFORM};\nuniform float ${CAMERA_CUT_FLOOR_UNIFORM};\nvarying vec3 ${CUT_VARYING};`)
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>${CUT_DISCARD}`);
  return true;
}

function patchMaterial(material) {
  if (!material || material.userData?.cameraCutaway) return;
  material.userData.cameraCutaway = true;
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous?.call(material, shader, renderer);
    patchCameraCutawayShader(shader);
  };
  const baseKey = material.customProgramCacheKey ? material.customProgramCacheKey() : '';
  material.customProgramCacheKey = () => `${baseKey}|camera-cutaway`;
  material.needsUpdate = true;
}

// Makes every material under `root` (a freshly cloned model, so the materials are its own) carry the cut-away.
export function applyCameraCutaway(root) {
  root.traverse((child) => {
    if (!child.isMesh || !child.material) return;
    if (Array.isArray(child.material)) child.material.forEach(patchMaterial);
    else patchMaterial(child.material);
  });
}
