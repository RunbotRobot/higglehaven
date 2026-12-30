// #5782 (leaf a and b): the far ring of other people. Pure cuts of a snapshot, the snapshot's own read, and the report's answer.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';
import { farRingFor, farIdFor, buildFarSnapshot, farSnapshot, FAR_RING_CAP, SNAPSHOT_KEY } from './lib/far-presence.js';

// The report's answer is cut from a snapshot kept for a few seconds by the site's cache; a test that changes what a person wears asks for a fresh one.
const freshSnapshot = () => caches.default.delete(new Request(SNAPSHOT_KEY));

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

  it('says how each person is drawn from far off, and nothing for the default body or for a word it does not know (#5782)', async () => {
    const rows = [
      ['plain', 'cell:5:0', 300, 10, 0, 0],                 // a snapshot cached before the look existed: six elements
      ['default', 'cell:5:0', 310, 10, 0, 0, null],
      ['own', 'cell:5:0', 320, 10, 0, 0, 'own'],
      ['helper', 'cell:5:0', 330, 10, 0, 0, 'assistant'],
      ['odd', 'cell:5:0', 340, 10, 0, 0, 'tr_template_id_or_anything'],
    ];
    const ring = await farRingFor(rows, self, new Set(), { nowMs: NOW });
    expect(ring.map((p) => [p.x, p.look])).toEqual([[300, undefined], [310, undefined], [320, 'own'], [330, 'assistant'], [340, undefined]]);
    expect(Object.keys(ring[0])).not.toContain('look');
  });

  it('gives a person the same id in the near ring as in the far one, for that day only (#5782)', async () => {
    const rows = [['me', 'cell:0:0', 10, 10, 0.04, 0], ['a', 'cell:5:0', 300, 10, 0.04, 0]];
    const [far] = await farRingFor(rows, self, new Set(), { nowMs: NOW });
    expect(await farIdFor('a', NOW)).toBe(far.id);
    expect(await farIdFor('a', NOW)).toBe(far.id); // kept, not worked out again
    expect(await farIdFor('a', NOW + 24 * 60 * 60 * 1000)).not.toBe(far.id);
    expect(await farIdFor('b', NOW)).not.toBe(far.id);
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

  it('marks someone wearing an avatar of their own, and nobody else: not the default body, not a worn template with no model (#5782)', async () => {
    await env.DB.prepare("INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, model_url) VALUES ('far-look-avatar', 'Far Look Avatar', '#aaaaaa', 1, 1, 2, 0, NULL, '/models/far-look-avatar.glb')").run();
    await env.DB.prepare("INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id) VALUES ('far-look-no-model', 'Far Look No Model', '#aaaaaa', 1, 1, 2, 0, NULL)").run();
    const wear = (who, templateId) => env.DB.prepare('UPDATE builders SET equipped_avatar_template_id = ? WHERE builder_id = ?').bind(templateId, who.builderId).run();
    const lookOf = async (who) => {
      const userId = (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(who.builderId).first()).user_id;
      return (await buildFarSnapshot(env.DB)).find((row) => row[0] === userId)?.[6];
    };
    await report(a, { landletId: 'cell:0:0', x: 5, y: 5 });
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
    expect([await lookOf(a), await lookOf(b)]).toEqual([null, null]);
    await wear(b, 'far-look-avatar');
    expect([await lookOf(a), await lookOf(b)]).toEqual([null, 'own']);
    // It reaches the person who asks, as one word and nothing about which avatar it is.
    const asked = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, far: true });
    expect(asked.body.far.map((p) => [p.x, p.look])).toEqual([[600, 'own']]);
    expect(JSON.stringify(asked.body.far)).not.toMatch(/far-look-avatar|\.glb/);
    await wear(b, 'far-look-no-model');
    expect(await lookOf(b)).toBeNull();
    await wear(b, 'a-template-that-was-deleted');
    expect(await lookOf(b)).toBeNull();
    await wear(b, null);
  });

  it('carries the address of the figure of a worn avatar that has one, with the seller\'s turn, and nothing for one that has none (#5782, leaf c)', async () => {
    await env.DB.prepare("INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, model_url, model_far_url, metadata_json) VALUES ('far-fig-avatar', 'Far Fig Avatar', '#aaaaaa', 1, 1, 2, 0, NULL, '/uploads/models/fig-full.glb', '/uploads/models/fig-far.glb', ?)").bind(JSON.stringify({ orientation: { rotationX: 0, rotationY: 1.5, rotationZ: 0 } })).run();
    const wear = (who, templateId) => env.DB.prepare('UPDATE builders SET equipped_avatar_template_id = ? WHERE builder_id = ?').bind(templateId, who.builderId).run();
    await report(a, { landletId: 'cell:0:0', x: 5, y: 5 });
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
    await wear(b, 'far-fig-avatar');
    await freshSnapshot();
    const asked = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, far: true });
    expect(asked.body.far).toHaveLength(1);
    expect(asked.body.far[0]).toMatchObject({ look: 'own', figure: { url: '/uploads/models/fig-far.glb', orientation: { rotationX: 0, rotationY: 1.5, rotationZ: 0 } } });
    expect(JSON.stringify(asked.body.far)).not.toContain('fig-full'); // the avatar's own file is the near ring's to say, not the far ring's
    // Their avatar with no far figure stays the one word `own`, and the default body says nothing.
    await env.DB.prepare("UPDATE catalog_templates SET model_far_url = NULL WHERE template_id = 'far-fig-avatar'").run();
    await freshSnapshot();
    const none = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, far: true });
    expect(none.body.far[0].look).toBe('own');
    expect(none.body.far[0].figure).toBeUndefined();
    await wear(b, null);
    await env.DB.prepare("UPDATE catalog_templates SET model_far_url = '/uploads/models/fig-far.glb' WHERE template_id = 'far-fig-avatar'").run();
  });

  it('the near ring names the figure too, for the hand-over to the far ring (#5782)', async () => {
    const wear = (who, templateId) => env.DB.prepare('UPDATE builders SET equipped_avatar_template_id = ? WHERE builder_id = ?').bind(templateId, who.builderId).run();
    await report(a, { landletId: 'cell:0:0', x: 5, y: 5 });
    await report(b, { landletId: 'cell:1:0', x: 70, y: 5 });
    await wear(b, 'far-fig-avatar');
    const near = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, nearby: true });
    expect(near.body.avatars.find((avatar) => avatar.builderId === b.builderId)?.equippedAvatar).toMatchObject({ modelUrl: '/uploads/models/fig-full.glb', farModelUrl: '/uploads/models/fig-far.glb' });
    await wear(b, null);
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
  });

  it('names a person by one id in both rings: far off, then in reach (#5782)', async () => {
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
    const farOff = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, far: true });
    expect(farOff.body.far).toHaveLength(1);
    const { id } = farOff.body.far[0];
    // They walk into the next square of ground, which is in reach.
    await report(b, { landletId: 'cell:1:0', x: 70, y: 5 });
    const inReach = await report(a, { landletId: 'cell:0:0', x: 5, y: 5, nearby: true });
    expect(inReach.body.avatars.map((avatar) => [avatar.builderId, avatar.farId])).toEqual([[b.builderId, id]]);
    await report(b, { landletId: 'cell:9:0', x: 600, y: 5 });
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
