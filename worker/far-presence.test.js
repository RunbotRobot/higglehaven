// #5782 (leaf a and b): the far ring of other people. Pure cuts of a snapshot, the snapshot's own read, and the report's answer.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';
import { farRingFor, buildFarSnapshot, farSnapshot, FAR_RING_CAP } from './lib/far-presence.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const self = { userId: 'me', areaId: 'cell:0:0', x: 10, y: 10 };

describe('the far ring cut from a snapshot', () => {
  it('is nearest first, rounds positions, and leaves out self, blocked people, the near ring and anyone out of reach', async () => {
    const rows = [
      ['me', 'cell:0:0', 10, 10, 0.04, 0],
      ['b', 'cell:30:0', 400.4, 10, 0.04, 1.23456],
      ['a', 'cell:5:0', 300.6, 10, 0.04, null],
      ['blocked', 'cell:4:0', 250, 10, 0.04, 0],
      ['near', 'cell:1:1', 50, 50, 0.04, 0],
      ['far', 'cell:80:0', 5000, 10, 0.04, 0],
    ];
    const ring = await farRingFor(rows, self, new Set(['blocked']), { nowMs: NOW });
    expect(ring.map((p) => [p.x, p.heading])).toEqual([[301, null], [400, 1.23]]);
    expect(ring.every((p) => /^[0-9a-f]{12}$/.test(p.id))).toBe(true);
    expect(JSON.stringify(ring)).not.toContain('"a"');
  });

  it('names a person differently on another day and caps the list', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => [`u${i}`, 'cell:20:0', 200 + i, 10, 0, 0]);
    const today = await farRingFor(rows, self, new Set(), { nowMs: NOW });
    const tomorrow = await farRingFor(rows, self, new Set(), { nowMs: NOW + 86_400_000 });
    expect(today).toHaveLength(FAR_RING_CAP);
    expect(today[0].id).not.toBe(tomorrow[0].id);
    expect(today[0].x).toBe(200);
  });
});

describe('the snapshot and the report answer', () => {
  let a;
  let b;
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    a = await signupBuilder('far-ring-a');
    b = await signupBuilder('far-ring-b');
  });
  const report = (who, body) => api('/presence', who.session({ method: 'POST', body: JSON.stringify({ z: 0, heading: 0, ...body }) }));

  it('reads the live rows once, never the flying, and is answered from the cache the second time', async () => {
    await report(a, { landletId: 'cell:0:0', x: 5, y: 5 });
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
    const rows = await buildFarSnapshot(env.DB);
    expect(rows.map((r) => r[1]).sort()).toEqual(['cell:0:0', 'cell:9:0']);
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5, flying: true });
    expect((await buildFarSnapshot(env.DB)).map((r) => r[1])).toEqual(['cell:0:0']);

    const store = new Map();
    const cache = { match: async (k) => store.get(k.url)?.clone(), put: async (k, r) => { store.set(k.url, r); } };
    const first = await farSnapshot(env.DB, { cache });
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
    expect(await farSnapshot(env.DB, { cache })).toEqual(first);
  });

  it('rides on the report only when asked, and a block empties it both ways', async () => {
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
    const plain = await report(a, { landletId: 'cell:0:0', x: 5, y: 5 });
    expect(plain.body.far).toBeUndefined();
    const asked = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, far: true });
    expect(asked.body.far.map((p) => p.x)).toEqual([600]);
    const asked2 = await report(b, { landletId: 'cell:9:0', x: 600, y: 5, far: true });
    expect(asked2.body.far.map((p) => p.x)).toEqual([5]);
    const userId = async (who) => (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(who.builderId).first()).user_id;
    await env.DB.prepare('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (?, ?)').bind(await userId(a), await userId(b)).run();
    expect((await report(a, { landletId: 'cell:0:0', x: 5, y: 5, far: true })).body.far).toEqual([]);
    expect((await report(b, { landletId: 'cell:9:0', x: 600, y: 5, far: true })).body.far).toEqual([]);
  });
});
