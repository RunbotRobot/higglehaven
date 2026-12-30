// #5782: other people drawn from far off. A far person is the default body simplified, never a different thing: the same proportions
// (the body's own constants), the same colours (src/shop/avatarColors.js: the blue clothes, the skin, the hair), so a person who comes
// near does not change colour or shape as the near ring takes over ("A change of version is never something a person can see"). An
// assistant on shift wears her own shirt from far off too. Someone wearing an avatar of their own is drawn as the same figure in a
// plain grey until their avatar's far version is drawn here: the far ring says only that they wear one (farPeopleLook.js).
//
// Two instanced meshes, so two draw calls however many people: the clothes (torso, arms and legs, coloured per person) and the head
// (skin and hair, the same for everyone). 212 triangles a figure, 8,480 for all forty (it was one blob of 96, 3,840 for forty, in one
// draw call). No chat, voice, crowding or tap belong to a far person, and someone who comes near is drawn
// by the near ring as before. The world is z up, as everywhere in Shop.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createFarPeopleState, applyFarList, farPeopleToDraw, handFarPersonOver, seedFarPerson, FAR_PEOPLE_CAP } from './farPeopleState.js';
import { farClothColor } from './farPeopleLook.js';
import { AVATAR_SKIN_COLOR, AVATAR_HAIR_COLOR } from './avatarColors.js';
import {
  SHOP_AVATAR_LEG_LENGTH_M, SHOP_AVATAR_LEG_RADIUS_M, SHOP_AVATAR_HIP_WIDTH_M, SHOP_AVATAR_TORSO_LENGTH_M, SHOP_AVATAR_TORSO_RADIUS_M,
  SHOP_AVATAR_ARM_LENGTH_M, SHOP_AVATAR_ARM_RADIUS_M, SHOP_AVATAR_SHOULDER_WIDTH_M, SHOP_AVATAR_HEAD_RADIUS_M,
} from '../main.js';

// One colour on every vertex of a part, as a plain (non-indexed) geometry so parts of different shapes merge.
function painted(geometry, color) {
  const plain = geometry.toNonIndexed();
  geometry.dispose();
  const c = new THREE.Color(color);
  const colors = new Float32Array(plain.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) { colors[i] = c.r; colors[i + 1] = c.g; colors[i + 2] = c.b; }
  plain.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return plain;
}
function merged(parts) {
  const geometry = mergeGeometries(parts);
  parts.forEach((part) => part.dispose());
  return geometry;
}

// A limb hanging from `topZ`: a five-sided cylinder stood along z, where the near body hangs its own (src/shop/avatar.js `limb`).
function limb(radius, length, x, topZ) {
  const g = new THREE.CylinderGeometry(radius, radius, length, 5, 1);
  g.rotateX(Math.PI / 2); // a cylinder stands along y; the world's up is z
  g.translate(x, 0, topZ - length / 2);
  return g;
}

// The clothes of the default body, each part where createShopAvatar puts it, in white so that each person's own colour is the instance's.
function clothesGeometry() {
  const torso = new THREE.CapsuleGeometry(SHOP_AVATAR_TORSO_RADIUS_M, SHOP_AVATAR_TORSO_LENGTH_M, 2, 6);
  torso.rotateX(Math.PI / 2);
  torso.translate(0, 0, SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M / 2 + SHOP_AVATAR_TORSO_RADIUS_M);
  const shoulderZ = SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M + SHOP_AVATAR_TORSO_RADIUS_M * 0.6;
  return merged([
    torso,
    limb(SHOP_AVATAR_LEG_RADIUS_M, SHOP_AVATAR_LEG_LENGTH_M, -SHOP_AVATAR_HIP_WIDTH_M, SHOP_AVATAR_LEG_LENGTH_M),
    limb(SHOP_AVATAR_LEG_RADIUS_M, SHOP_AVATAR_LEG_LENGTH_M, SHOP_AVATAR_HIP_WIDTH_M, SHOP_AVATAR_LEG_LENGTH_M),
    limb(SHOP_AVATAR_ARM_RADIUS_M, SHOP_AVATAR_ARM_LENGTH_M, -SHOP_AVATAR_SHOULDER_WIDTH_M, shoulderZ),
    limb(SHOP_AVATAR_ARM_RADIUS_M, SHOP_AVATAR_ARM_LENGTH_M, SHOP_AVATAR_SHOULDER_WIDTH_M, shoulderZ),
  ].map((part) => painted(part, 0xffffff)));
}

// The head and its hair, in their own colours. The hair is the near body's cap: a slightly smaller sphere, flattened, set up and a
// little back, so the face stays skin (+y is the front, as on the near body).
function headGeometry() {
  const headZ = SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M + SHOP_AVATAR_TORSO_RADIUS_M * 2 + SHOP_AVATAR_HEAD_RADIUS_M;
  const head = new THREE.SphereGeometry(SHOP_AVATAR_HEAD_RADIUS_M, 6, 4);
  head.rotateX(Math.PI / 2);
  head.translate(0, 0, headZ);
  const hair = new THREE.SphereGeometry(SHOP_AVATAR_HEAD_RADIUS_M * 0.95, 6, 4);
  hair.rotateX(Math.PI / 2);
  hair.scale(1, 0.95, 0.75);
  hair.translate(0, -SHOP_AVATAR_HEAD_RADIUS_M * 0.05, headZ + SHOP_AVATAR_HEAD_RADIUS_M * 0.32);
  return merged([painted(head, AVATAR_SKIN_COLOR), painted(hair, AVATAR_HAIR_COLOR)]);
}

const trianglesOf = (geometry) => geometry.attributes.position.count / 3;

export function createFarPeople(scene) {
  const state = createFarPeopleState();
  const clothes = new THREE.InstancedMesh(clothesGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true }), FAR_PEOPLE_CAP);
  const heads = new THREE.InstancedMesh(headGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true }), FAR_PEOPLE_CAP);
  clothes.name = 'far-people';
  heads.name = 'far-people-heads';
  for (const mesh of [clothes, heads]) {
    mesh.count = 0;
    mesh.frustumCulled = false; // instances span the world; the bounding sphere is the one figure's
    scene.add(mesh);
  }
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 0, 1);
  const cloth = new THREE.Color();
  return {
    // The server's `far` list for this report.
    setList(list, nowMs, nearIds = null) { applyFarList(state, list, nowMs, nearIds); },
    // The handovers with the near ring (farPeopleState.js): into reach, and out of it.
    handOver(id, at, nowMs) { return handFarPersonOver(state, id, at, nowMs); },
    seed(person, nowMs) { return seedFarPerson(state, person, nowMs); },
    // Once a frame: move, grow and shrink everyone, and draw them.
    update(nowMs) {
      const people = farPeopleToDraw(state, nowMs);
      let n = 0;
      for (const person of people) {
        if (person.size <= 0.001) continue;
        position.set(person.x, person.y, person.z);
        quaternion.setFromAxisAngle(up, person.heading);
        scale.setScalar(person.size);
        matrix.compose(position, quaternion, scale);
        clothes.setMatrixAt(n, matrix);
        heads.setMatrixAt(n, matrix);
        clothes.setColorAt(n, cloth.setHex(farClothColor(person.look)));
        n += 1;
      }
      clothes.count = n;
      heads.count = n;
      clothes.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
      if (clothes.instanceColor) clothes.instanceColor.needsUpdate = true;
    },
    clear() { state.people.clear(); clothes.count = 0; heads.count = 0; },
    count() { return clothes.count; },
    // Read-only, for e2e and live looks: where each far person is drawn, how much of them, and what they are drawn as.
    drawn(nowMs) {
      return farPeopleToDraw(state, nowMs).map((p) => ({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), z: p.z, size: Math.round(p.size * 100) / 100, ...(p.look ? { look: p.look } : {}) }));
    },
    trianglesPerFigure() { return trianglesOf(clothes.geometry) + trianglesOf(heads.geometry); },
    dispose() {
      for (const mesh of [clothes, heads]) { scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose(); mesh.dispose(); }
    },
  };
}
