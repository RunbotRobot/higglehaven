// #5782: a still copy of a rigged model, and the far figure made from it.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { hasSkinnedMesh, stillPoseClip, bakeSkinnedModel, disposeBakedModel, avatarFarFigureSync, buildAvatarFarFigure } from './skinnedBake.js';
import { countTriangles } from './geometrySimplify.js';

// A two-bone figure 1.8 tall along Z: the lower half follows `hip`, the upper half follows `chest`, which hangs from `hip`.
function figure({ armatureOffset = 0 } = {}) {
  const hip = new THREE.Bone();
  hip.name = 'hip';
  hip.position.set(0, 0, armatureOffset);
  const chest = new THREE.Bone();
  chest.name = 'chest';
  chest.position.set(0, 0, 0.9);
  hip.add(chest);
  const geometry = new THREE.BoxGeometry(0.4, 0.4, 1.8, 1, 1, 6);
  geometry.translate(0, 0, 0.9 + armatureOffset);
  const position = geometry.getAttribute('position');
  const skinIndex = [];
  const skinWeight = [];
  for (let i = 0; i < position.count; i += 1) {
    const upper = position.getZ(i) - armatureOffset > 0.9 ? 1 : 0;
    skinIndex.push(upper, 0, 0, 0);
    skinWeight.push(1, 0, 0, 0);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0x336699 }));
  mesh.name = 'body';
  const group = new THREE.Group();
  group.add(hip, mesh);
  group.updateMatrixWorld(true); // the bones' places, before the skeleton takes them as its bind pose
  mesh.bind(new THREE.Skeleton([hip, chest]));
  // An idle that leans the chest a quarter turn about X, held for the whole clip, and a walk the still figure must not take.
  const lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const idle = new THREE.AnimationClip('idle', 1, [new THREE.QuaternionKeyframeTrack('chest.quaternion', [0, 1], [...lean.toArray(), ...lean.toArray()])]);
  const twist = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1);
  const walk = new THREE.AnimationClip('walk', 1, [new THREE.QuaternionKeyframeTrack('hip.quaternion', [0, 1], [...twist.toArray(), ...twist.toArray()])]);
  return { group, mesh, chest, clips: [walk, idle] };
}

// Where a model is drawn, as the GPU draws it: each vertex through its skin, then the mesh's world matrix.
function drawnBox(model) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  model.traverse((child) => {
    if (!child.isMesh) return;
    if (child.isSkinnedMesh) child.skeleton.update();
    const position = child.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i);
      if (child.isSkinnedMesh) child.applyBoneTransform(i, v);
      box.expandByPoint(v.applyMatrix4(child.matrixWorld));
    }
  });
  return box;
}
const close = (a, b, eps = 1e-4) => a.min.distanceTo(b.min) < eps && a.max.distanceTo(b.max) < eps;

describe('a still copy of a rigged model (#5782)', () => {
  it('stands every vertex where the bones put it, as plain meshes with no skin, and leaves the model as it was', () => {
    const { group, mesh } = figure({ armatureOffset: 1.5 });
    group.position.set(10, 20, 0.5);
    group.rotation.z = 1;
    const before = drawnBox(group);
    const still = bakeSkinnedModel(group);
    expect(hasSkinnedMesh(group)).toBe(true);
    expect(hasSkinnedMesh(still)).toBe(false);
    const [copy] = still.children;
    expect(copy.isMesh && !copy.isSkinnedMesh).toBe(true);
    expect(copy.geometry.getAttribute('skinIndex')).toBeUndefined();
    expect(copy.geometry.getAttribute('skinWeight')).toBeUndefined();
    expect(copy.material).toBe(mesh.material);
    expect(copy.geometry).not.toBe(mesh.geometry);
    // The copy is in the model's own frame: put where the model is, it is drawn where the model is drawn.
    still.applyMatrix4(group.matrixWorld);
    expect(close(drawnBox(still), before)).toBe(true);
    expect(mesh.geometry.getAttribute('skinIndex')).toBeDefined();
    expect(close(drawnBox(group), before)).toBe(true);
    disposeBakedModel(still);
  });

  it('is posed by the clip it is given, and the model is put back in its rest pose afterwards', () => {
    const { group, chest, clips } = figure();
    const rest = drawnBox(group);
    expect(rest.max.z).toBeCloseTo(1.8, 4);
    const idle = stillPoseClip(clips);
    expect(idle.name).toBe('idle');
    const still = bakeSkinnedModel(group, { clip: idle });
    // The chest leans a quarter turn about X at 0.9 up: the upper half lies along -Y, so the figure is about half as tall and reaches out.
    const posed = drawnBox(still);
    expect(posed.max.z).toBeLessThan(1.2);
    expect(posed.min.y).toBeLessThan(-0.85);
    expect(chest.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6);
    expect(close(drawnBox(group), rest)).toBe(true);
  });

  it('keeps a plain mesh that rides with a rigged model where it is', () => {
    const { group } = figure();
    const hat = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial());
    hat.position.set(0, 0, 2);
    group.add(hat);
    const still = bakeSkinnedModel(group);
    expect(still.children).toHaveLength(2);
    expect(close(drawnBox(still), drawnBox(group))).toBe(true);
  });

  it('picks the idle clip by the seller\'s stored choice where there is one, and none where the model has none', () => {
    const { clips } = figure();
    expect(stillPoseClip(clips, { idle: 'walk' }).name).toBe('walk');
    expect(stillPoseClip([])).toBeNull();
    expect(stillPoseClip(undefined)).toBeNull();
  });
});

// A heavy rigged figure with no clips, like e2e/fixtures/test-skinned-high-poly.glb (20,000 triangles on one bone): a tall
// ellipsoid of about that many triangles, standing on the ground. This suite runs without a disk, so it is made here.
function heavyFigure() {
  const bone = new THREE.Bone();
  const geometry = new THREE.SphereGeometry(1, 100, 100);
  geometry.scale(0.3, 0.3, 0.9);
  geometry.translate(0, 0, 0.9);
  const count = geometry.getAttribute('position').count;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(count * 4).fill(0), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: count * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0x884422 }));
  const group = new THREE.Group();
  group.add(bone, mesh);
  group.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([bone]));
  return group;
}

describe('the far figure of an avatar (#5782)', () => {
  it('is made from the avatar standing in its idle pose, and is a plain still model', () => {
    const { group, clips } = figure();
    group.animations = clips;
    const figureOf = avatarFarFigureSync(group);
    expect(figureOf.pose).toBe('idle');
    expect(hasSkinnedMesh(figureOf.object)).toBe(false);
    // The idle leans the upper half over, so the figure is about half as tall as the model at rest (1.8).
    figureOf.object.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(figureOf.object).getSize(new THREE.Vector3());
    expect(size.z).toBeLessThan(1.2);
    expect(size.z).toBeGreaterThan(0.8);
    expect(figureOf.triangles.far).toBeLessThanOrEqual(figureOf.triangles.full);
    // With the seller's stored choice of clips the pose follows it; with no clips at all the figure stands as the file rests.
    expect(avatarFarFigureSync(group, { clips: [] }).pose).toBe('rest');
    figureOf.dispose();
  });

  it('reduces a heavy rigged model to a few hundred triangles that fill the same space, in its rest pose when it has no idle clip', () => {
    const avatar = heavyFigure();
    const full = drawnBox(avatar);
    const figureOf = avatarFarFigureSync(avatar);
    expect(figureOf.pose).toBe('rest');
    expect(figureOf.triangles.full).toBeGreaterThan(19000);
    let triangles = 0;
    figureOf.object.traverse((child) => { if (child.isMesh) triangles += countTriangles(child.geometry); });
    expect(triangles).toBe(figureOf.triangles.far);
    expect(triangles).toBeLessThanOrEqual(400);
    expect(triangles).toBeGreaterThan(10);
    figureOf.object.updateMatrixWorld(true);
    const far = new THREE.Box3().setFromObject(figureOf.object);
    const fullSize = full.getSize(new THREE.Vector3());
    const farSize = far.getSize(new THREE.Vector3());
    for (const axis of ['x', 'y', 'z']) expect(Math.abs(farSize[axis] - fullSize[axis])).toBeLessThan(0.15 * Math.max(fullSize.x, fullSize.y, fullSize.z));
    figureOf.dispose();
  });

  it('made in slices, it hands the frame back between them and ends with the same figure', async () => {
    const whole = avatarFarFigureSync(heavyFigure());
    let frames = 0;
    let clock = 0;
    const sliced = await buildAvatarFarFigure(heavyFigure(), { frameBudgetMs: 1, now: () => (clock += 2), nextFrame: async () => { frames += 1; } });
    expect(frames).toBeGreaterThan(1);
    expect(sliced.triangles).toEqual(whole.triangles);
    expect(sliced.pose).toBe('rest');
  });

  it('is nothing for a model with no skeleton: that is a product, and has simpler versions of its own', () => {
    const chair = new THREE.Group();
    chair.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    expect(avatarFarFigureSync(chair)).toBeNull();
  });
});
