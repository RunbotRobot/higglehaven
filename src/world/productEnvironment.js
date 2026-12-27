// #5767: the light a metal surface reflects. No scene in the app set an environment, so a product the generator marks as metal (its base
// colour carried by a metalness map) drew near black: a metal surface has almost no diffuse colour of its own and, with only a sun and a flat
// ambient, nothing to reflect. This bakes one small soft environment from the world's own sky (a sky colour overhead, a pale haze at the
// horizon, the grass below) into a prefiltered map, once per renderer, and every scene that draws a product mounts it ("One model, not a
// hybrid": Shop and Build's world, Sell's showroom, the seller's preview, the product card's turning view and the catalog thumbnails).
//
// The app is z-up, so the gradient runs along z. The environment lights non-metal surfaces a little too (it is image-based light for every
// standard material), so `PRODUCT_ENVIRONMENT_INTENSITY` is kept low and the scenes' flat ambient light is lowered by `AMBIENT_GIVEN_UP`
// where the environment is on, which keeps a non-metal product close to how it already looked; the stills on #5767 are the check.
//
// It fails open: a renderer that cannot bake (a test double, a context that does not support it) simply leaves the scene as it was.
import * as THREE from 'three';
import { METAL_THRESHOLD, reflectsSky } from '../skyLit.js';

// The sky and ground the world draws (src/world/scene.js's 0x87ceeb sky; the standard grass), with a pale haze between, as on the dome's horizon.
export const SKY_ENVIRONMENT = Object.freeze({ top: 0x87ceeb, horizon: 0xe4efe2, ground: 0x4a8a35 });
export const PRODUCT_ENVIRONMENT_INTENSITY = 0.6;
export const AMBIENT_GIVEN_UP = 0.25; // the share of a scene's flat ambient light that the environment replaces
// The bake's cube size. The sky is a smooth gradient, so a small bake draws the same: on the owner's metal avatar, 64 against three.js's
// default 256 differs by at most 3 of 255 on any channel of any pixel, and the one-off bake takes 0.3 s in place of 1.35 s on software
// rendering (#5767, measured 2026-12-27). That stall is what held Build's card on CI when the environment first went in.
export const ENVIRONMENT_BAKE_SIZE = 64;

const baked = new WeakMap(); // renderer -> prefiltered environment texture (or null when it could not be made)

// The colour of the sky at a direction, z up: z = 1 straight up, 0 the horizon, -1 straight down. Pure, so a test can read it.
export function skyEnvironmentColor(z, palette = SKY_ENVIRONMENT) {
  const clamped = Math.max(-1, Math.min(1, z));
  const top = new THREE.Color(palette.top);
  const horizon = new THREE.Color(palette.horizon);
  const ground = new THREE.Color(palette.ground);
  if (clamped >= 0) return horizon.lerp(top, Math.pow(clamped, 0.6));
  return horizon.lerp(ground, Math.min(1, -clamped * 4)); // the ground takes over just below the horizon
}

function skyEnvironmentScene(palette) {
  const geometry = new THREE.SphereGeometry(1, 32, 16);
  geometry.rotateX(Math.PI / 2); // three.js's sphere has its poles on +/-y; stand it so its pole is the app's +z
  const colors = [];
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i += 1) {
    const length = Math.hypot(position.getX(i), position.getY(i), position.getZ(i));
    const color = skyEnvironmentColor(position.getZ(i) / length, palette);
    colors.push(color.r, color.g, color.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  return { scene, geometry, material };
}

// The prefiltered map for this renderer, baked on first use. Returns null when it cannot be made.
export function productEnvironmentTexture(renderer, palette = SKY_ENVIRONMENT, Generator = THREE.PMREMGenerator) {
  if (!renderer || typeof renderer.getContext !== 'function') return null;
  if (baked.has(renderer)) return baked.get(renderer);
  let texture = null;
  try {
    const generator = new Generator(renderer);
    const { scene, geometry, material } = skyEnvironmentScene(palette);
    texture = generator.fromScene(scene, 0.04, 0.1, 100, { size: ENVIRONMENT_BAKE_SIZE }).texture;
    // One texture for the whole renderer, given to many materials: tearing one model down must never free it
    // (src/world/models.js disposeMaterialTextures leaves a texture with this mark alone).
    if (texture) texture.userData = { ...(texture.userData || {}), sharedEnvironment: true };
    geometry.dispose();
    material.dispose();
    generator.dispose();
  } catch (error) {
    texture = null;
  }
  baked.set(renderer, texture);
  return texture;
}

// Mount the environment on a scene that draws products. `ambient` is the scene's flat ambient light, lowered by AMBIENT_GIVEN_UP when the
// environment took (so a scene that could not bake keeps its old look exactly). Returns true when the environment is on.
export function mountProductEnvironment(scene, renderer, { ambient = null, intensity = PRODUCT_ENVIRONMENT_INTENSITY, Generator = THREE.PMREMGenerator } = {}) {
  const texture = productEnvironmentTexture(renderer, SKY_ENVIRONMENT, Generator);
  if (!texture) return false;
  scene.environment = texture;
  scene.environmentIntensity = intensity;
  if (ambient && !ambient.userData.environmentGaveUp) {
    ambient.intensity *= 1 - AMBIENT_GIVEN_UP;
    ambient.userData.environmentGaveUp = true;
  }
  return true;
}

// A surface that needs something to reflect (src/skyLit.js: metal by its own numbers, or a far version marked as made from one).
export { METAL_THRESHOLD };
export function isMetalMaterial(material) {
  return reflectsSky(material);
}
export function hasMetalSurface(root) {
  let found = false;
  root.traverse((object) => {
    if (found || !object.isMesh) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (isMetalMaterial(material)) { found = true; return; }
    }
  });
  return found;
}

// #5767, the world scene (Shop, Build, Sell's showroom). There the environment cannot be mounted on the scene: the grass, the
// plots and every non-metal product are standard materials too and would all shift. So it is given to a product's METAL
// materials only, one by one (`envMap`), and the scene's own environment stays off: a brick, the ground and a person look
// exactly as they did, and metal has the sky to reflect. `texture` is productEnvironmentTexture(renderer); with none (a
// renderer that could not bake) nothing changes. A material that already carries it is left alone, so this can be called
// on every copy of a model. Returns how many materials it lit.
export function applyMetalEnvironment(root, texture, { intensity = PRODUCT_ENVIRONMENT_INTENSITY } = {}) {
  if (!root || !texture) return 0;
  let lit = 0;
  root.traverse((object) => {
    if (!object.isMesh) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!isMetalMaterial(material) || !('envMap' in material)) continue;
      if (material.envMap !== texture || material.envMapIntensity !== intensity) {
        material.envMap = texture;
        material.envMapIntensity = intensity;
        material.needsUpdate = true;
      }
      lit += 1;
    }
  });
  return lit;
}

// #5767, worn avatars: a model that is drawn only as itself (a person's avatar has no cheaper versions, near or far) takes the
// sky on its metal as soon as it is loaded. Only a model with a metal surface pays for the bake; any other is left exactly as it
// was. Fails open like the rest: no renderer, or one that cannot bake, lights nothing. Returns how many materials it lit.
export function lightModelMetal(root, renderer, options = {}) {
  if (!root || !hasMetalSurface(root)) return 0;
  return applyMetalEnvironment(root, productEnvironmentTexture(renderer, SKY_ENVIRONMENT, options.Generator), options);
}

// Take the environment off a scene and give its ambient light back. Safe to call when it was never mounted.
export function unmountProductEnvironment(scene, { ambient = null } = {}) {
  scene.environment = null;
  if (ambient && ambient.userData.environmentGaveUp) {
    ambient.intensity /= 1 - AMBIENT_GIVEN_UP;
    ambient.userData.environmentGaveUp = false;
  }
}

// The environment only for a product that has metal in it, so the bake (which compiles shaders, and stalls a slow machine) is paid when a
// metal product is shown and never for the many that have none; a product without metal leaves the scene exactly as it was.
export function mountProductEnvironmentForModel(scene, renderer, model, options = {}) {
  // A product the world lights (src/world/models.js prepareSkyLight) hands its copies the world renderer's sky on their own
  // materials. This scene has its own light for metal, and may be drawn by another renderer, so the copy gives that up first.
  if (model) releaseMetalEnvironment(model);
  if (model && hasMetalSurface(model)) return mountProductEnvironment(scene, renderer, options);
  unmountProductEnvironment(scene, options);
  return false;
}

// Takes the baked sky off a model's own materials (applyMetalEnvironment put it there), leaving the scene's environment, or
// nothing, to light them. A baked sky belongs to the renderer that made it: another renderer cannot read it and would draw
// the reflection black. So anything that draws a copy of a product outside the world's own scene (a preview with its own
// renderer, a thumbnail) calls this on its copy; the copy owns its materials, so the product in the world keeps its sky.
// Returns how many materials it changed.
export function releaseMetalEnvironment(root) {
  if (!root) return 0;
  let released = 0;
  root.traverse((object) => {
    if (!object.isMesh) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material || !material.envMap || !material.envMap.userData?.sharedEnvironment) continue;
      material.envMap = null;
      material.envMapIntensity = 1;
      material.needsUpdate = true;
      released += 1;
    }
  });
  return released;
}
