// #6107 (direction 3, first slice): the browser remembers which models got no middle version.
import { describe, expect, it } from 'vitest';
import { TIER_MEMORY_KEY, TIER_MEMORY_MAX_MODELS, rememberNoMid, rememberedNoMid, tierMemoryStamp } from './tierMemory.js';

function fakeStorage(start = {}) {
  const data = { ...start };
  return { data, getItem: (key) => (key in data ? data[key] : null), setItem: (key, value) => { data[key] = String(value); } };
}

describe('what a browser remembers about models that got no middle version (#6107)', () => {
  it('remembers a model by its file, and nothing about any other', () => {
    const storage = fakeStorage();
    expect(rememberedNoMid('/uploads/a.glb', storage)).toBe(false);
    rememberNoMid('/uploads/a.glb', storage);
    expect(rememberedNoMid('/uploads/a.glb', storage)).toBe(true);
    expect(rememberedNoMid('/uploads/b.glb', storage)).toBe(false);
  });

  it('forgets everything made under other rules', () => {
    const storage = fakeStorage({ [TIER_MEMORY_KEY]: JSON.stringify({ stamp: 'older rules', noMid: ['/uploads/a.glb'] }) });
    expect(rememberedNoMid('/uploads/a.glb', storage)).toBe(false);
    rememberNoMid('/uploads/b.glb', storage);
    expect(JSON.parse(storage.data[TIER_MEMORY_KEY])).toEqual({ stamp: tierMemoryStamp(), noMid: ['/uploads/b.glb'] });
  });

  it('keeps the most recent models, not all of them', () => {
    const storage = fakeStorage();
    for (let i = 0; i < TIER_MEMORY_MAX_MODELS + 5; i++) rememberNoMid(`/uploads/${i}.glb`, storage);
    expect(rememberedNoMid('/uploads/0.glb', storage)).toBe(false);
    expect(rememberedNoMid(`/uploads/${TIER_MEMORY_MAX_MODELS + 4}.glb`, storage)).toBe(true);
    expect(JSON.parse(storage.data[TIER_MEMORY_KEY]).noMid).toHaveLength(TIER_MEMORY_MAX_MODELS);
  });

  it('works with storage blocked, missing or holding rubbish', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(rememberedNoMid('/uploads/a.glb', blocked)).toBe(false);
    expect(() => rememberNoMid('/uploads/a.glb', blocked)).not.toThrow();
    expect(rememberedNoMid('/uploads/a.glb', null)).toBe(false);
    expect(() => rememberNoMid('/uploads/a.glb', null)).not.toThrow();
    expect(rememberedNoMid('/uploads/a.glb', fakeStorage({ [TIER_MEMORY_KEY]: '{not json' }))).toBe(false);
    expect(rememberedNoMid('/uploads/a.glb', fakeStorage({ [TIER_MEMORY_KEY]: JSON.stringify({ stamp: tierMemoryStamp(), noMid: 7 }) }))).toBe(false);
  });
});
