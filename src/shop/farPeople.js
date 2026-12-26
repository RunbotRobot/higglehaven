// #5782: other people drawn from far off. One instanced mesh (one draw call, 96 triangles a figure, 3,840 for all forty) of a simplified
// figure: a body and a head in the brand's green, standing where the far ring (farPeopleState.js) says. It is the far version of a
// person, never a different thing: no chat, voice, crowding or tap belong to it, and someone who comes near is drawn by the
// near ring as before. The world is z up, as everywhere in Shop.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createFarPeopleState, applyFarList, farPeopleToDraw, FAR_PEOPLE_CAP } from './farPeopleState.js';

const BODY_COLOR = 0x6f9e5b; // the world's green, matching the default body's shirt
const HEAD_COLOR = 0xe8c9a0;

function figureGeometry() {
  const body = new THREE.CapsuleGeometry(0.26, 0.8, 2, 6);
  body.rotateX(Math.PI / 2); // a capsule stands along y; the world's up is z
  body.translate(0, 0, 0.68);
  const head = new THREE.SphereGeometry(0.16, 6, 4);
  head.rotateX(Math.PI / 2);
  head.translate(0, 0, 1.58);
  for (const [geometry, color] of [[body, BODY_COLOR], [head, HEAD_COLOR]]) {
    const c = new THREE.Color(color);
    const colors = new Float32Array(geometry.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) { colors[i] = c.r; colors[i + 1] = c.g; colors[i + 2] = c.b; }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  const merged = mergeGeometries([body.toNonIndexed(), head.toNonIndexed()]);
  body.dispose(); head.dispose();
  return merged;
}

export function createFarPeople(scene) {
  const state = createFarPeopleState();
  const geometry = figureGeometry();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.InstancedMesh(geometry, material, FAR_PEOPLE_CAP);
  mesh.count = 0;
  mesh.frustumCulled = false; // instances span the world; the bounding sphere is the one figure's
  mesh.name = 'far-people';
  scene.add(mesh);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 0, 1);
  return {
    // The server's `far` list for this report.
    setList(list, nowMs) { applyFarList(state, list, nowMs); },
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
        mesh.setMatrixAt(n, matrix);
        n += 1;
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    },
    clear() { state.people.clear(); mesh.count = 0; },
    count() { return mesh.count; },
    drawn(nowMs) { return farPeopleToDraw(state, nowMs).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), z: p.z, size: Math.round(p.size * 100) / 100 })); }, // read-only, for e2e and live looks
    dispose() { scene.remove(mesh); geometry.dispose(); material.dispose(); mesh.dispose(); },
  };
}
