// #3414 (Model tiers 2/7, #3412): the seller-side glue that turns an optimised
// model into stored mid and far versions. The browser-only pieces (parse,
// export, frame wait, upload) are injected, so this checks the decisions: what
// is stored, what is skipped, and that nothing here ever fails an upload.
import { describe, expect, it, vi } from 'vitest';
import { createAndUploadModelTiers, generateModelTierBlobs, rescaleAndUploadModelTiers, generateAvatarFarFigureBlob, AVATAR_FAR_FIGURE_MAX_TRIANGLES } from './modelTierUpload.js';

const FULL_SIZE = 1000;
const fullBlob = new Blob([new Uint8Array(FULL_SIZE)], { type: 'model/gltf-binary' });

function blobOf(size) {
  return new Blob([new Uint8Array(size)], { type: 'model/gltf-binary' });
}

function deps({ mid = { object: 'mid-object', sharesFullModel: false }, far = { object: 'far-object', sharesFullModel: false }, sizes = { 'mid-object': 300, 'far-object': 40 } } = {}) {
  const upload = vi.fn(async (file, { tier }) => ({ modelUrl: `/uploads/models/${tier}.glb`, sizeBytes: file.size }));
  return {
    parseModel: vi.fn(async () => 'scene'),
    buildTiers: vi.fn(async () => ({ mid, far })),
    exportGlb: vi.fn(async (object) => blobOf(sizes[object] ?? 5)),
    nextFrame: vi.fn(async () => {}),
    upload,
  };
}

describe('generateModelTierBlobs', () => {
  it('exports the mid and far versions as blobs smaller than the full model', async () => {
    const d = deps();
    const out = await generateModelTierBlobs(fullBlob, d);
    expect(out.mid.size).toBe(300);
    expect(out.far.size).toBe(40);
    expect(d.parseModel).toHaveBeenCalledWith(fullBlob);
  });

  it('skips a tier the builder returned as the full model itself (nothing smaller to store)', async () => {
    const d = deps({ mid: { object: 'mid-object', sharesFullModel: true } });
    const out = await generateModelTierBlobs(fullBlob, d);
    expect(out.mid).toBeNull();
    expect(out.far).not.toBeNull();
  });

  it('skips a tier whose exported file is not smaller than the full model', async () => {
    const d = deps({ sizes: { 'mid-object': FULL_SIZE, 'far-object': 40 } });
    const out = await generateModelTierBlobs(fullBlob, d);
    expect(out.mid).toBeNull();
    expect(out.far.size).toBe(40);
  });

  it('reports progress in plain words', async () => {
    const onProgress = vi.fn();
    await generateModelTierBlobs(fullBlob, { ...deps(), onProgress });
    expect(onProgress).toHaveBeenCalledWith('Preparing distance versions…');
  });
});

describe('generateAvatarFarFigureBlob (#5782)', () => {
  const figureDeps = ({ figure = { object: 'figure-object', pose: 'idle', triangles: { full: 20000, far: 180 } }, size = 60 } = {}) => {
    const dispose = vi.fn();
    return {
      dispose,
      parseAvatar: vi.fn(async () => 'avatar-scene'),
      buildFigure: vi.fn(async () => (figure ? { ...figure, dispose } : null)),
      exportGlb: vi.fn(async () => blobOf(size)),
      nextFrame: vi.fn(async () => {}),
    };
  };

  it('exports the still, reduced figure as a file smaller than the avatar, says its pose, and frees what it made', async () => {
    const d = figureDeps();
    const out = await generateAvatarFarFigureBlob(fullBlob, { clipRoles: { idle: 'Stand' }, ...d });
    expect(out.blob.size).toBe(60);
    expect(out.pose).toBe('idle');
    expect(out.triangles).toEqual({ full: 20000, far: 180 });
    expect(d.parseAvatar).toHaveBeenCalledWith(fullBlob);
    expect(d.buildFigure).toHaveBeenCalledWith('avatar-scene', expect.objectContaining({ clipRoles: { idle: 'Stand' } }));
    expect(d.exportGlb).toHaveBeenCalledWith('figure-object', {});
    expect(d.dispose).toHaveBeenCalledTimes(1);
  });

  it('is nothing for a file with no skeleton', async () => {
    const d = figureDeps({ figure: null });
    expect(await generateAvatarFarFigureBlob(fullBlob, d)).toBeNull();
    expect(d.exportGlb).not.toHaveBeenCalled();
  });

  it('takes the next lightest faithful version where no far version read as the avatar (1,079 triangles, measured on a worn avatar)', async () => {
    const d = figureDeps({ figure: { object: 'figure-object', pose: 'rest', triangles: { full: 54935, far: 1079 } } });
    const out = await generateAvatarFarFigureBlob(fullBlob, d);
    expect(out.triangles.far).toBe(1079);
    expect(AVATAR_FAR_FIGURE_MAX_TRIANGLES).toBe(1200);
  });

  it('refuses a figure that could not be made light, without exporting it, and still frees it', async () => {
    const d = figureDeps({ figure: { object: 'figure-object', pose: 'rest', triangles: { full: 20000, far: AVATAR_FAR_FIGURE_MAX_TRIANGLES + 1 } } });
    expect(await generateAvatarFarFigureBlob(fullBlob, d)).toBeNull();
    expect(d.exportGlb).not.toHaveBeenCalled();
    expect(d.dispose).toHaveBeenCalledTimes(1);
  });

  it('refuses a figure whose file is not smaller than the avatar itself', async () => {
    const d = figureDeps({ size: FULL_SIZE });
    expect(await generateAvatarFarFigureBlob(fullBlob, d)).toBeNull();
    expect(d.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('createAndUploadModelTiers', () => {
  it('uploads each tier as its own kind and returns the URLs', async () => {
    const d = deps();
    const out = await createAndUploadModelTiers(fullBlob, FULL_SIZE, d);
    expect(out).toEqual({ modelMidUrl: '/uploads/models/mid.glb', modelFarUrl: '/uploads/models/far.glb' });
    expect(d.upload.mock.calls.map(([, options]) => options)).toEqual([{ tier: 'mid' }, { tier: 'far' }]);
  });

  it('never rejects: a failure to build leaves the product with no tiers', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps();
    d.buildTiers = vi.fn(async () => { throw new Error('simplifier choked'); });
    await expect(createAndUploadModelTiers(fullBlob, FULL_SIZE, d)).resolves.toEqual({ modelMidUrl: null, modelFarUrl: null });
    warn.mockRestore();
  });

  it('keeps the tier that stored when the other fails to upload', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps();
    d.upload = vi.fn(async (file, { tier }) => {
      if (tier === 'mid') throw new Error('storage full');
      return { modelUrl: '/uploads/models/far.glb', sizeBytes: file.size };
    });
    await expect(createAndUploadModelTiers(fullBlob, FULL_SIZE, d)).resolves.toEqual({ modelMidUrl: null, modelFarUrl: '/uploads/models/far.glb' });
    warn.mockRestore();
  });

  it('does not send a tier the server would refuse as no smaller than the stored full model', async () => {
    const d = deps();
    d.upload = vi.fn(async (file, { tier }) => ({ modelUrl: `/uploads/models/${tier}.glb`, sizeBytes: tier === 'mid' ? FULL_SIZE : file.size }));
    const out = await createAndUploadModelTiers(fullBlob, FULL_SIZE, d);
    expect(out).toEqual({ modelMidUrl: null, modelFarUrl: '/uploads/models/far.glb' });
  });

  it('#5782: a model with a skeleton gets a still far figure stored as its far version, and no mid version', async () => {
    const skinnedScene = { traverse: (visit) => visit({ isSkinnedMesh: true }) };
    const d = {
      ...deps({ mid: { object: 'mid-object', sharesFullModel: true }, far: { object: 'far-object', sharesFullModel: true } }),
      parseModel: vi.fn(async () => skinnedScene),
      parseAvatar: vi.fn(async () => 'avatar-scene'),
      buildFigure: vi.fn(async () => ({ object: 'figure-object', pose: 'idle', triangles: { full: 20000, far: 180 }, dispose: vi.fn() })),
      exportGlb: vi.fn(async () => blobOf(60)),
    };
    const out = await createAndUploadModelTiers(fullBlob, FULL_SIZE, { ...d, clipRoles: { idle: 'Stand' } });
    expect(out).toEqual({ modelMidUrl: null, modelFarUrl: '/uploads/models/far.glb' });
    expect(d.upload.mock.calls.map(([, options]) => options)).toEqual([{ tier: 'far' }]);
    expect(d.buildFigure).toHaveBeenCalledWith('avatar-scene', expect.objectContaining({ clipRoles: { idle: 'Stand' } }));
  });

  it('#5782: an avatar whose figure cannot be made is stored with no far version, and the upload goes on', async () => {
    const skinnedScene = { traverse: (visit) => visit({ isSkinnedMesh: true }) };
    const d = {
      ...deps({ mid: { object: 'mid-object', sharesFullModel: true }, far: { object: 'far-object', sharesFullModel: true } }),
      parseModel: vi.fn(async () => skinnedScene),
      parseAvatar: vi.fn(async () => 'avatar-scene'),
      buildFigure: vi.fn(async () => null),
    };
    await expect(createAndUploadModelTiers(fullBlob, FULL_SIZE, d)).resolves.toEqual({ modelMidUrl: null, modelFarUrl: null });
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('#5782: a model without a skeleton never asks for a figure', async () => {
    const d = { ...deps(), buildFigure: vi.fn(async () => null), parseAvatar: vi.fn(async () => 'x') };
    await createAndUploadModelTiers(fullBlob, FULL_SIZE, d);
    expect(d.parseAvatar).not.toHaveBeenCalled();
  });

  it('stops uploading once the seller has moved on', async () => {
    const d = deps();
    let calls = 0;
    const out = await createAndUploadModelTiers(fullBlob, FULL_SIZE, { ...d, shouldContinue: () => calls++ < 1 });
    expect(d.upload).toHaveBeenCalledTimes(1);
    expect(out.modelFarUrl).toBeNull();
  });
});

describe('rescaleAndUploadModelTiers', () => {
  it('rescales each named tier by the same factor and stores it again', async () => {
    const d = deps();
    d.fetchBlob = vi.fn(async () => blobOf(80));
    d.rescale = vi.fn(async (blob, factor) => blobOf(blob.size + factor));
    const out = await rescaleAndUploadModelTiers(
      { modelMidUrl: '/uploads/models/a.glb', modelFarUrl: '/uploads/models/b.glb' }, 2, FULL_SIZE, d,
    );
    expect(out).toEqual({ modelMidUrl: '/uploads/models/mid.glb', modelFarUrl: '/uploads/models/far.glb' });
    expect(d.rescale.mock.calls.map(([, factor]) => factor)).toEqual([2, 2]);
  });

  it('skips a tier that is not there and drops one that fails, without rejecting', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps();
    d.fetchBlob = vi.fn(async () => { throw new Error('gone'); });
    const out = await rescaleAndUploadModelTiers({ modelMidUrl: '/uploads/models/a.glb', modelFarUrl: null }, 2, FULL_SIZE, d);
    expect(out).toEqual({ modelMidUrl: null, modelFarUrl: null });
    expect(d.fetchBlob).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
