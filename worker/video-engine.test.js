// #5283 leaf 3: the generator sits behind one interface (worker/lib/video-generation.js), so a second engine is a new object.
// This pins what the rest of the job code relies on: an engine's own task statuses are read into one shape, and the rule
// "a content-policy rejection keeps the credit, every other failure returns it" lives in that reading.
import { describe, expect, it } from 'vitest';
import { videoEngine, inFlightProgress } from './lib/video-generation.js';

describe('the video engine interface (#5283)', () => {
  const engine = videoEngine();

  it('offers the whole interface', () => {
    for (const fn of ['configured', 'uploadView', 'startTask', 'getTask', 'readTask']) expect(typeof engine[fn]).toBe('function');
    expect(typeof engine.name).toBe('string');
  });

  it('is unconfigured without its key, so no outbound call is attempted', () => {
    expect(engine.configured({})).toBe(false);
  });

  it('reads a finished task into a model address and the output keys', () => {
    expect(engine.readTask({ status: 'success', output: { model_url: 'https://x/y.glb', rendered_image: 'z' } }))
      .toMatchObject({ state: 'success', modelUrl: 'https://x/y.glb', outputKeys: ['model_url', 'rendered_image'] });
    expect(engine.readTask({ status: 'success' })).toMatchObject({ state: 'success', modelUrl: null, outputKeys: [] });
  });

  it('reads in-flight statuses and clamps progress to a whole number 0 to 100', () => {
    expect(engine.readTask({ status: 'queued' }).state).toBe('queued');
    expect(engine.readTask({ status: 'running', progress: 41.6 })).toMatchObject({ state: 'running', progress: 42 });
    expect(engine.readTask({ status: 'running', progress: 400 }).progress).toBe(100);
    expect(engine.readTask({ status: 'running', progress: 'x' }).progress).toBeUndefined();
  });

  it('returns the credit for every failure but a content-policy rejection', () => {
    for (const status of ['failed', 'cancelled', 'expired']) {
      expect(engine.readTask({ status }).failure).toMatchObject({ refundCredit: true });
    }
    const banned = engine.readTask({ status: 'banned' });
    expect(banned.state).toBe('failed');
    expect(banned.failure.refundCredit).toBe(false);
    expect(banned.failure.message).toMatch(/credit for this attempt was used/);
  });

  it('shows a waiting job as waiting, a working one with the engine\'s progress, and a sending one before any task', () => {
    expect(inFlightProgress({ provider_task_id: null }, null)).toEqual({ stage: 'sending' });
    expect(inFlightProgress({ provider_task_id: 't' }, { status: 'queued' })).toEqual({ stage: 'waiting' });
    expect(inFlightProgress({ provider_task_id: 't' }, { status: 'running', progress: 30 })).toEqual({ stage: 'making', progress: 30 });
  });
});
