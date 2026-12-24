// #5657 (leaf of #5654): what a page of a lándlet's placed products costs D1. Products placed in one batch share a `created_at`, and a
// cursor that cannot seek inside that tie makes page k read the k-1 pages before it again (a lándlet of 1,650 products read about 15,300
// rows to load, measured on the live site). Each page must read about its own rows. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

const LANDLET = 'page-rows-landlet';
const COUNT = 450; // five pages of 100
const SAME_MOMENT = '2026-12-24T00:00:00.000Z';
let visitor;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const host = await signupBuilder('page-rows-host');
  visitor = await signupBuilder('page-rows-visitor');
  await env.DB.prepare("INSERT INTO landlets (landlet_id, name, status, owner_builder_id) VALUES (?, 'Rows', 'claimed', ?)").bind(LANDLET, host.builderId).run();
  await env.DB.prepare(
    "INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id) VALUES ('page-rows-brick', 'Brick', '#aaaaaa', 1, 1, 1, 0, NULL)",
  ).run();
  // One batch, one moment: every row has the same created_at, as a pasted wall's bricks do.
  const statements = [];
  for (let i = 0; i < COUNT; i += 1) {
    statements.push(env.DB.prepare(
      "INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, created_at) VALUES (?, ?, 'page-rows-brick', 1, 1, ?)",
    ).bind(`page-rows-${String(i).padStart(4, '0')}`, LANDLET, SAME_MOMENT));
  }
  for (let i = 0; i < statements.length; i += 90) await env.DB.batch(statements.slice(i, i + 90));
});

// One page as the page asks for it, with the rows the whole request read (the `x-server-timing` answer, #4542).
async function page(cursor) {
  const query = new URLSearchParams({ landletId: LANDLET, limit: '100' });
  if (cursor) query.set('cursor', cursor);
  const { response, body } = await api(`/instances?${query}`, visitor.session({ headers: { 'x-server-timing': '1' } }));
  expect(response.status).toBe(200);
  const rows = /d1rows;dur=0;desc="(\d+) rows read"/.exec(response.headers.get('server-timing') || '');
  expect(rows).not.toBeNull();
  return { ...body, rowsRead: Number(rows[1]) };
}

describe('paging a lándlet\'s placed products (#5657)', () => {
  it('returns every product once, in order, and no page reads the pages before it', async () => {
    const seen = [];
    const rowsRead = [];
    let cursor = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const answer = await page(cursor);
      seen.push(...answer.instances.map((instance) => instance.instanceId));
      rowsRead.push(answer.rowsRead);
      cursor = answer.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(COUNT);
    expect(new Set(seen).size).toBe(COUNT);
    expect(seen).toEqual([...seen].sort());
    expect(rowsRead).toHaveLength(5);
    // A page reads its own 101 rows and the few the request needs for the session and the lándlet; never the pages before it.
    for (const rows of rowsRead) expect(rows).toBeLessThan(115);
  });
});
