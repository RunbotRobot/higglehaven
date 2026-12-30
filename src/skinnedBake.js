// #5782: a still copy of a model that has a skeleton, so that it can be reduced like any product.
//
// The builder of a model's simpler versions (src/modelTiers.js) declines anything skinned: reducing a skinned mesh destroys what
// binds it to its bones (#1552). A person drawn from far off needs no bones. Here every skinned mesh of a model is replaced by a plain
// one whose vertices stand where the bones put them, in one pose, with the skin dropped; the result is an ordinary still model, and
// its far version is the far figure of someone wearing that avatar.
//
// The pose is the first frame of the avatar's idle clip when it has one, because that is how the avatar stands when it is seen near;
// the rest pose of a rigged file is usually arms out to the sides, which nobody ever sees it in. A model with no idle clip is baked
// as it rests, which is also how the near ring draws it (it has no clip to play).
//
// No DOM and no network: it runs in the seller's browser at upload and in the backfill's page, and in node for its tests.
import { AnimationMixer, Group, Mesh, Matrix4, Vector3 } from 'three';
import { pickAvatarClips } from './avatarClipNames.js';
import { modelTierSteps, DEFAULT_FRAME_BUDGET_MS } from './modelTiers.js';

export function hasSkinnedMesh(model) {
  let skinned = false;
  model?.traverse?.((child) => { if (child.isSkinnedMesh) skinned = true; });
  return skinned;
}

// The clip the still figure is posed by: the avatar's idle clip (by the seller's stored choice of clips where there is one, else by
// name, as the near ring picks it), or null.
export function stillPoseClip(clips, clipRoles = null) {
  return pickAvatarClips(clips, undefined, clipRoles).idle ?? null;
}

// A new Group of plain meshes standing where `model`'s meshes are drawn, in the model's own frame. A skinned mesh is baked through its
// bones; a plain mesh keeps its geometry (cloned, so the copy owns what it holds). Materials are shared with `model`, not copied:
// dispose the copy with disposeBakedModel, which leaves them alone. `clip` poses the model first (its first frame, or `time` seconds
// in); the model is put back as it was before this returns.
export function bakeSkinnedModel(model, { clip = null, time = 0 } = {}) {
  let mixer = null;
  if (clip) {
    mixer = new AnimationMixer(model);
    mixer.clipAction(clip).play();
    mixer.setTime(time);
  }
  model.updateMatrixWorld(true);
  const toModel = new Matrix4().copy(model.matrixWorld).invert();
  const baked = new Group();
  baked.name = model.name || 'still';
  const v = new Vector3();
  model.traverse((child) => {
    if (!child.isMesh || !child.geometry?.getAttribute?.('position')) return;
    const geometry = child.geometry.clone();
    if (child.isSkinnedMesh) {
      child.skeleton.update();
      const from = child.geometry.getAttribute('position');
      const to = geometry.getAttribute('position');
      for (let i = 0; i < from.count; i += 1) {
        v.fromBufferAttribute(from, i);
        child.applyBoneTransform(i, v);
        to.setXYZ(i, v.x, v.y, v.z);
      }
      to.needsUpdate = true;
      geometry.deleteAttribute('skinIndex');
      geometry.deleteAttribute('skinWeight');
      // The file's normals belong to the pose it was modelled in; the still figure's are worked out for the pose it stands in.
      if (geometry.getAttribute('normal')) geometry.computeVertexNormals();
    }
    geometry.morphAttributes = {}; // a still figure shows no morph
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, child.material);
    mesh.name = child.name;
    // Where the mesh is drawn, in the model's own frame, so the copy can be placed wherever the model is.
    new Matrix4().multiplyMatrices(toModel, child.matrixWorld).decompose(mesh.position, mesh.quaternion, mesh.scale);
    baked.add(mesh);
  });
  if (mixer) {
    mixer.stopAllAction(); // puts every bone back where the file left it
    mixer.uncacheRoot(model);
    model.updateMatrixWorld(true);
  }
  baked.updateMatrixWorld(true);
  return baked;
}

// Frees what bakeSkinnedModel made. The materials (and their textures) belong to the model it was baked from.
export function disposeBakedModel(baked) {
  baked?.traverse?.((child) => { if (child.isMesh) child.geometry?.dispose?.(); });
}

// The far figure of an avatar: the model stood still in its idle pose (or as it rests), and that still model's far version, made and
// checked by the same builder as any product's (tens to about two hundred triangles, one mesh, colour in the vertices, no texture).
// A model with no skeleton is not an avatar that walks, and has no far figure here: null.
// Returns { object, pose: 'idle' | 'rest', triangles: { full, far }, dispose() }. `object` is the far figure; when the still model was
// already small enough to be its own far version, `object` is the still model itself. dispose() frees the still model either way
// (and so `object` in that case): call it once the figure has been exported.
export function* avatarFarFigureSteps(model, { clips = model?.animations, clipRoles = null, ...tierOptions } = {}) {
  if (!hasSkinnedMesh(model)) return null;
  const clip = stillPoseClip(clips, clipRoles);
  const still = bakeSkinnedModel(model, { clip });
  const tiers = yield* modelTierSteps(still, tierOptions);
  return {
    object: tiers.far.object,
    pose: clip ? 'idle' : 'rest',
    triangles: { full: tiers.stats.full, far: tiers.stats.far },
    dispose() { disposeBakedModel(still); },
  };
}

// The same job in slices of at most about frameBudgetMs, awaiting nextFrame() between them, so a seller's page keeps drawing while
// the figure is made (#3396; the same pacing as buildModelTiers).
export async function buildAvatarFarFigure(model, options = {}) {
  const frameBudgetMs = options.frameBudgetMs ?? DEFAULT_FRAME_BUDGET_MS;
  const now = options.now ?? (() => performance.now());
  const nextFrame = options.nextFrame ?? (() => new Promise((resolve) => setTimeout(resolve, 0)));
  const job = avatarFarFigureSteps(model, options);
  let sliceStart = now();
  let step = job.next();
  while (!step.done) {
    if (now() - sliceStart >= frameBudgetMs) {
      await nextFrame();
      sliceStart = now();
    }
    step = job.next();
  }
  return step.value;
}

export function avatarFarFigureSync(model, options = {}) {
  const job = avatarFarFigureSteps(model, options);
  let step = job.next();
  while (!step.done) step = job.next();
  return step.value;
}
