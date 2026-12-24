// #4560: the shop polls GET /api/credit-orbs?landletId=... about once a second per person, and both of its
// queries filter on landlet_id. With only collected_at and spawned_at indexed, each call read every uncollected
// orb in the world (149 rows live). This pins that a call now reads about the asked-about landlet's rows only.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { handleCreditOrbs } from './lib/credit-orbs.js';
import { createD1Timing } from './lib/d1-timing.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const inserts = [];
  for (let i = 0; i < 200; i += 1) {
    inserts.push(env.DB.prepare('INSERT INTO credit_orbs (orb_id, landlet_id, x_m, y_m) VALUES (?, ?, 0, 0)').bind(`other-${i}`, `other-landlet-${i % 7}`));
  }
  for (let i = 0; i < 3; i += 1) {
    inserts.push(env.DB.prepare('INSERT INTO credit_orbs (orb_id, landlet_id, x_m, y_m) VALUES (?, ?, 0, 0)').bind(`mine-${i}`, 'read-cost-landlet'));
  }
  await env.DB.batch(inserts);
});

describe('GET /api/credit-orbs?landletId= read cost (#4560)', () => {
  it('both queries use the landlet index', async () => {
    for (const sql of [
      "SELECT orb_id FROM credit_orbs WHERE collected_at IS NULL AND landlet_id = 'x' ORDER BY spawned_at",
      "SELECT orb_id FROM credit_orbs WHERE landlet_id = 'x' AND collected_at >= '2026-01-01'",
    ]) {
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
      expect(results.map((row) => row.detail).join(' ')).toContain('idx_credit_orbs_landlet_collected');
    }
  });

  it('a call reads the landlet\'s own rows, not every uncollected orb', async () => {
    const timing = createD1Timing();
    const db = timing.wrap(env.DB);
    const url = new URL('https://example.test/api/credit-orbs?landletId=read-cost-landlet');
    const response = await handleCreditOrbs(new Request(url), db, ['credit-orbs'], url);
    const body = await response.json();
    expect(body.orbs).toHaveLength(3);
    expect(timing.stats.rowsRead).toBeLessThan(20);
  });
});

// #5658: the Shop's refresh names every lándlet whose orbs are loaded in one request, so it is one request a refresh and still
// reads only those lándlets' rows.
describe('GET /api/credit-orbs?landletIds= (#5658)', () => {
  const ask = async (landletIds) => {
    const timing = createD1Timing();
    const url = new URL(`https://example.test/api/credit-orbs?landletIds=${landletIds}`);
    const response = await handleCreditOrbs(new Request(url), timing.wrap(env.DB), ['credit-orbs'], url);
    return { body: await response.json(), stats: timing.stats };
  };

  it('answers for all the asked lándlets in one batch, each orb with its lándlet, reading only their rows', async () => {
    await env.DB.prepare("UPDATE credit_orbs SET collected_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE orb_id = 'other-0'").run();
    const { body, stats } = await ask('read-cost-landlet,other-landlet-0,,read-cost-landlet');
    const mine = body.orbs.filter((orb) => orb.landletId === 'read-cost-landlet');
    const other = body.orbs.filter((orb) => orb.landletId === 'other-landlet-0');
    expect(mine).toHaveLength(3);
    expect(other).toHaveLength(28); // 29 of the 200 fall on other-landlet-0; one was just collected
    expect(body.orbs).toHaveLength(31);
    expect(body.collectedOrbIds).toEqual(['other-0']);
    expect(stats.trips).toBe(1);
    expect(stats.rowsRead).toBeLessThan(80); // the two lándlets' 32 rows, read by two statements; never the 203 in the world
  });

  // #5672: most refreshes only need to hear what was collected, and that must not re-read the orbs still standing.
  it('with collectedOnly answers only the ids collected a moment ago, and reads next to nothing', async () => {
    const timing = createD1Timing();
    const url = new URL('https://example.test/api/credit-orbs?landletIds=read-cost-landlet,other-landlet-0&collectedOnly=1');
    const response = await handleCreditOrbs(new Request(url), timing.wrap(env.DB), ['credit-orbs'], url);
    const body = await response.json();
    expect(body).toEqual({ collectedOrbIds: ['other-0'] }); // collected in the test above; no list of standing orbs at all
    expect(timing.stats.trips).toBe(1);
    expect(timing.stats.rowsRead).toBeLessThan(6); // the one collected row and its index entry; the 31 standing orbs are not read
  });

  it('refuses no ids, and more ids than one request may name', async () => {
    const url = (ids) => new URL(`https://example.test/api/credit-orbs?landletIds=${ids}`);
    await expect(handleCreditOrbs(new Request(url(',')), env.DB, ['credit-orbs'], url(','))).rejects.toMatchObject({ status: 400 });
    const many = Array.from({ length: 41 }, (_, i) => `l${i}`).join(',');
    await expect(handleCreditOrbs(new Request(url(many)), env.DB, ['credit-orbs'], url(many))).rejects.toMatchObject({ status: 400 });
    const most = Array.from({ length: 40 }, (_, i) => `l${i}`).join(',');
    expect((await (await handleCreditOrbs(new Request(url(most)), env.DB, ['credit-orbs'], url(most))).json()).orbs).toEqual([]);
  });
});
