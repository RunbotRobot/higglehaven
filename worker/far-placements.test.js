// #3417 (5/7 of #3412): GET /api/far-placements?tile=x,y -- compact, edge-cached,
// public placements for far view. Content rules mirror what a shopper sees up
// close (published vs draft, suspended builder/seller, delisted); the encoding
// round-trips; a cache hit costs no query; activating a version invalidates.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  api, signupAdmin, signupBuilder, signupSeller, createGreenbeltLandletAs,
} from './test-helpers.js';
import { decodeFarPlacements } from './lib/far-placements-encoding.js';
import {
  FAR_PLACEMENT_TILE_M, FAR_PLACEMENT_CACHE_TTL_S, FAR_PLACEMENT_DRAFT_CACHE_TTL_S, farPlacementCentersForTemplates, invalidateFarPlacementCenters,
} from './lib/far-placements.js';

let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('far-admin')).session;
});

// Each test uses its own tile (a distinct far-away centre) so no test sees
// another's landlets or cached tile.
let nextTile = 40;
function freshTile() {
  nextTile += 1;
  return { x: nextTile, y: -nextTile, center: { x: nextTile * FAR_PLACEMENT_TILE_M + 100, y: -nextTile * FAR_PLACEMENT_TILE_M + 100 } };
}
const readTile = (tile) => api(`/far-placements?tile=${tile.x},${tile.y}`);

async function setupLandlet(landletId, center, builder) {
  const created = await createGreenbeltLandletAs(adminSession, landletId, center);
  expect(created.response.status).toBe(201);
  if (builder) {
    const claimed = await api(`/landlets/${landletId}/claim`, builder.session({ method: 'POST' }));
    expect(claimed.response.status).toBe(200);
  }
}

async function createTemplate(templateId, seller) {
  const created = await api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({
      templateId, sellerId: seller.sellerId, name: `Far ${templateId}`, color: '#123456',
      dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500,
    }),
  }));
  expect(created.response.status).toBe(201);
}

async function place(builder, landletId, templateId, fields = {}) {
  const placed = await api('/instances', builder.session({
    method: 'POST',
    body: JSON.stringify({ instanceId: `i-${crypto.randomUUID()}`, landletId, templateId, x: 0, y: 0, ...fields }),
  }));
  expect(placed.response.status).toBe(201);
  return placed.body.instance;
}

describe('GET /api/far-placements?tiles= (#5670)', () => {
  it('answers several tiles in one request, in the order asked, each the same body as a single read', async () => {
    const a = freshTile();
    const b = freshTile();
    const single = await readTile(a);
    const batch = await api(`/far-placements?tiles=${a.x},${a.y};${b.x},${b.y}`);
    expect(batch.response.status).toBe(200);
    expect(batch.body.tiles).toHaveLength(2);
    expect(batch.body.tiles[0]).toEqual(single.body);
    expect(batch.body.tiles[1]).toEqual((await readTile(b)).body);
  });

  it('refuses nothing, too many, malformed and out-of-world tiles with a plain 400', async () => {
    expect((await api('/far-placements?tiles=')).response.status).toBe(400);
    const seventeen = Array.from({ length: 17 }, (_, i) => `${i},0`).join(';');
    expect((await api(`/far-placements?tiles=${seventeen}`)).response.status).toBe(400);
    expect((await api('/far-placements?tiles=1,1;abc')).response.status).toBe(400);
    expect((await api('/far-placements?tiles=1,1;5000,0')).response.status).toBe(400);
  });
});

describe('GET /api/far-placements (#3417)', () => {
  it('returns a landlet\'s placements compactly, round-trips through the decoder, and omits what far view never uses', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-basic-seller');
    const builder = await signupAdmin('far-basic-builder');
    await createTemplate('far-basic-a', seller);
    await createTemplate('far-basic-b', seller);
    await setupLandlet('far-basic-landlet', tile.center, builder);
    await place(builder, 'far-basic-landlet', 'far-basic-a', { x: 3.14159, y: -2.5, z: 1, rotationZ: 1.23456, scale: 2, label: 'secret label' });
    await place(builder, 'far-basic-landlet', 'far-basic-b', { x: 5, y: 6 });
    await place(builder, 'far-basic-landlet', 'far-basic-a', { x: -4, y: 4 });

    const { response, body } = await readTile(tile);
    expect(response.status).toBe(200);
    expect(body.tile).toEqual({ x: tile.x, y: tile.y, sizeM: FAR_PLACEMENT_TILE_M });
    // The product table lists each product once; items refer to it by index.
    expect([...body.templates].sort()).toEqual(['far-basic-a', 'far-basic-b']);
    expect(body.landlets).toHaveLength(1);
    const [landlet] = body.landlets;
    expect(landlet).toMatchObject({ id: 'far-basic-landlet', cx: tile.center.x, cy: tile.center.y });
    expect(landlet.items).toHaveLength(3);
    // Compact: arrays of numbers, rounded to a centimetre / milliradian.
    for (const item of landlet.items) expect(item.every((value) => typeof value === 'number')).toBe(true);
    expect(JSON.stringify(body)).not.toContain('secret label');

    const decoded = decodeFarPlacements(body);
    const rounded = decoded.landlets[0].items.find((item) => item.templateId === 'far-basic-a' && item.scale === 2);
    expect(rounded).toMatchObject({ x: 3.14, y: -2.5, z: 1, rotationZ: 1.235, scale: 2, crop: null });
    expect(decoded.landlets[0].items.map((item) => item.templateId).sort()).toEqual(['far-basic-a', 'far-basic-a', 'far-basic-b']);
  });

  it('only returns landlets whose centre is inside the requested tile, and validates the tile', async () => {
    const tile = freshTile();
    const other = freshTile();
    const builder = await signupAdmin('far-tile-builder');
    const otherBuilder = await signupAdmin('far-tile-other-builder');
    const seller = await signupSeller('far-tile-seller');
    await createTemplate('far-tile-template', seller);
    await setupLandlet('far-tile-in', tile.center, builder);
    await setupLandlet('far-tile-out', other.center, otherBuilder);
    await place(builder, 'far-tile-in', 'far-tile-template');
    await place(otherBuilder, 'far-tile-out', 'far-tile-template');

    const { body } = await readTile(tile);
    expect(body.landlets.map((l) => l.id)).toEqual(['far-tile-in']);

    for (const bad of ['', 'tile=1', 'tile=a,b', 'tile=1,2,3', 'tile=99999,0', 'tile=1.5,2']) {
      const result = await api(`/far-placements${bad ? `?${bad}` : ''}`);
      expect(result.response.status, bad).toBe(400);
    }
    const empty = await api('/far-placements?tile=-900,-900');
    expect(empty.response.status).toBe(200);
    expect(empty.body.landlets).toEqual([]);
  });

  it('shows the published version, not the draft, once a landlet has one, and activating invalidates the cached tile', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-pub-seller');
    const builder = await signupAdmin('far-pub-builder');
    await createTemplate('far-pub-template', seller);
    await setupLandlet('far-pub-landlet', tile.center, builder);
    await place(builder, 'far-pub-landlet', 'far-pub-template', { x: 1, y: 1 });

    const versioned = await api('/landlets/far-pub-landlet/versions', builder.session({ method: 'POST', body: JSON.stringify({ name: 'v1' }) }));
    expect(versioned.response.status).toBe(201);
    const versionId = versioned.body.version.versionId;

    // Before activation the landlet has no published version: the draft shows.
    const draftRead = await readTile(tile);
    expect(draftRead.body.landlets[0].items).toHaveLength(1);

    const activated = await api(`/landlets/far-pub-landlet/versions/${versionId}/activate`, builder.session({ method: 'POST' }));
    expect(activated.response.status).toBe(200);

    // The draft moves on; shoppers (and far view) keep seeing the published copy.
    await place(builder, 'far-pub-landlet', 'far-pub-template', { x: 9, y: 9 });
    await place(builder, 'far-pub-landlet', 'far-pub-template', { x: 8, y: 8 });
    const afterActivate = await api(`/far-placements?tile=${tile.x},${tile.y}`);
    expect(afterActivate.response.headers.get('x-far-placements-cache')).toBe('miss'); // invalidated by the activation
    expect(afterActivate.body.landlets[0].items).toHaveLength(1);
  });

  it('serves a repeat read from the cache without querying D1, and says so', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-cache-seller');
    const builder = await signupAdmin('far-cache-builder');
    await createTemplate('far-cache-template', seller);
    await setupLandlet('far-cache-landlet', tile.center, builder);
    await place(builder, 'far-cache-landlet', 'far-cache-template');

    const first = await readTile(tile);
    expect(first.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(first.response.headers.get('cache-control')).toMatch(/public, max-age=\d+/);
    expect(first.body.landlets[0].items).toHaveLength(1);

    // A change made straight in the database is invisible to a hit: proof that
    // the second read did not query D1.
    await env.DB.prepare('DELETE FROM placed_instances WHERE landlet_id = ?').bind('far-cache-landlet').run();
    const second = await readTile(tile);
    expect(second.response.headers.get('x-far-placements-cache')).toBe('hit');
    expect(second.body).toEqual(first.body);
  });

  it('leaves out a suspended seller\'s products, a delisted product, and everything on a suspended builder\'s landlet', async () => {
    const tile = freshTile();
    const goodSeller = await signupSeller('far-vis-good-seller');
    const badSeller = await signupSeller('far-vis-bad-seller');
    const builder = await signupAdmin('far-vis-builder');
    const suspendedBuilder = await signupAdmin('far-vis-suspended-builder');
    await createTemplate('far-vis-good', goodSeller);
    await createTemplate('far-vis-bad', badSeller);
    await createTemplate('far-vis-delisted', goodSeller);
    await setupLandlet('far-vis-landlet', tile.center, builder);
    await setupLandlet('far-vis-suspended-landlet', { x: tile.center.x + 50, y: tile.center.y + 50 }, suspendedBuilder);
    await place(builder, 'far-vis-landlet', 'far-vis-good');
    await place(builder, 'far-vis-landlet', 'far-vis-bad', { x: 2 });
    await place(builder, 'far-vis-landlet', 'far-vis-delisted', { x: 3 });
    await place(suspendedBuilder, 'far-vis-suspended-landlet', 'far-vis-good');

    // The suspended seller's instance is removed from drafts at suspension
    // (#2986); put it back directly so the read-side filter is what is tested.
    await env.DB.prepare(`
      INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at)
      SELECT ?, user_id, user_id, 'far test', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM sellers WHERE seller_id = ?
    `).bind(`susp-${crypto.randomUUID()}`, badSeller.sellerId).run();
    await env.DB.prepare(`
      INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m)
      VALUES (?, 'far-vis-landlet', 'far-vis-bad', 2, 2)
    `).bind(`i-${crypto.randomUUID()}`).run();
    await env.DB.prepare(`UPDATE catalog_templates SET delisted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE template_id = 'far-vis-delisted'`).run();
    await env.DB.prepare(`
      INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at)
      SELECT ?, user_id, user_id, 'far test builder', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM builders WHERE builder_id = ?
    `).bind(`susp-${crypto.randomUUID()}`, suspendedBuilder.builderId).run();

    const { body } = await readTile(tile);
    const decoded = decodeFarPlacements(body);
    expect(decoded.landlets.map((l) => l.id)).toEqual(['far-vis-landlet']);
    expect(decoded.landlets[0].items.map((item) => item.templateId)).toEqual(['far-vis-good']);
  });

  it('keeps the response small for a dense landlet (829 placed items)', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-dense-seller');
    const builder = await signupAdmin('far-dense-builder');
    await createTemplate('far-dense-brick', seller);
    await setupLandlet('far-dense-landlet', tile.center, builder);
    const statements = [];
    for (let i = 0; i < 829; i += 1) {
      statements.push(env.DB.prepare(`
        INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, z_m, rotation_z_rad)
        VALUES (?, 'far-dense-landlet', 'far-dense-brick', ?, ?, ?, ?)
      `).bind(`dense-${i}`, (i % 40) * 0.8 - 16, Math.floor(i / 40) * 0.4 - 4, (i % 7) * 0.25, (i % 4) * 1.5708));
    }
    for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));

    const { response, body } = await api(`/far-placements?tile=${tile.x},${tile.y}`, { headers: { 'x-server-timing': '1' } });
    // #5670: what building the tile reads. A product's visibility is worked out once, not once for every placed copy of it
    // (measured here: 3,321 rows for these 829 copies of one product before, four a copy, and 1,665 now, the copy and its
    // index entry; the fleet's lándlet of 5,450 read 28,700 on the live site).
    const rowsRead = Number(/d1rows;dur=0;desc="(\d+) rows read"/.exec(response.headers.get('server-timing') || '')?.[1]);
    console.log(`far-placements rows read for an 829-item landlet: ${rowsRead}`);
    expect(rowsRead).toBeLessThan(829 * 2 + 40);
    const raw = new TextEncoder().encode(JSON.stringify(body));
    // What actually crosses the network: the edge gzips JSON responses.
    const gzipped = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    console.log(`far-placements response for an 829-item landlet: ${raw.length} bytes raw (${(raw.length / 829).toFixed(1)} per item), ${gzipped.length} bytes gzipped`);
    expect(response.status).toBe(200);
    expect(body.landlets[0].items).toHaveLength(829);
    expect(raw.length).toBeLessThan(40_000);
    expect(gzipped.length).toBeLessThan(8_000);
  });
});

describe('a published lándlet is not read again when its tile is built again (#5670)', () => {
  const rowsReadOf = (response) => Number(/d1rows;dur=0;desc="(\d+) rows read"/.exec(response.headers.get('server-timing') || '')?.[1]);
  const timedRead = (tile) => api(`/far-placements?tile=${tile.x},${tile.y}`, { headers: { 'x-server-timing': '1' } });

  it('reads the version once, then builds the tile from what it kept; a delisted product still goes, and a new version shows', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-kept-seller');
    const builder = await signupAdmin('far-kept-builder');
    await createTemplate('far-kept-brick', seller);
    await createTemplate('far-kept-lamp', seller);
    await setupLandlet('far-kept-landlet', tile.center, builder);
    const COUNT = 400;
    const statements = [];
    for (let i = 0; i < COUNT; i += 1) {
      statements.push(env.DB.prepare(`
        INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, z_m, rotation_z_rad)
        VALUES (?, 'far-kept-landlet', ?, ?, ?, 0, 0)
      `).bind(`kept-${i}`, i < 10 ? 'far-kept-lamp' : 'far-kept-brick', (i % 20) * 0.5, Math.floor(i / 20) * 0.5));
    }
    for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
    const publish = async (name) => {
      const versioned = await api('/landlets/far-kept-landlet/versions', builder.session({ method: 'POST', body: JSON.stringify({ name }) }));
      expect(versioned.response.status).toBe(201);
      const activated = await api(`/landlets/far-kept-landlet/versions/${versioned.body.version.versionId}/activate`, builder.session({ method: 'POST' }));
      expect(activated.response.status).toBe(200);
    };
    await publish('v1');

    const first = await timedRead(tile);
    expect(first.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(first.body.landlets[0].items).toHaveLength(COUNT);
    const firstRows = rowsReadOf(first.response);

    // The tile's minute in the cache passes (dropped here): it is built again, and the version's rows are not read again.
    await invalidateFarPlacementCenters([{ center_x_m: tile.center.x, center_y_m: tile.center.y }]);
    const second = await timedRead(tile);
    expect(second.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(second.body).toEqual(first.body);
    const secondRows = rowsReadOf(second.response);
    // Measured: 811 rows the first time (each copy and its index entry), 10 when built again.
    expect(firstRows).toBeGreaterThanOrEqual(COUNT);
    expect(secondRows).toBeLessThan(40);

    // Whether a product may be shown is still asked every time: delisting one takes its copies out of the next build.
    await env.DB.prepare("UPDATE catalog_templates SET delisted_at = '2026-12-24T00:00:00Z' WHERE template_id = 'far-kept-lamp'").run();
    await invalidateFarPlacementCenters([{ center_x_m: tile.center.x, center_y_m: tile.center.y }]);
    const third = await readTile(tile);
    expect(third.body.landlets[0].items).toHaveLength(COUNT - 10);
    expect(third.body.templates).toEqual(['far-kept-brick']);

    // A new version has a new id: what was kept for the old one is not used for it.
    await env.DB.prepare("DELETE FROM placed_instances WHERE landlet_id = 'far-kept-landlet' AND instance_id >= 'kept-2'").run();
    await publish('v2');
    const fourth = await readTile(tile);
    const left = (await env.DB.prepare("SELECT count(*) AS n FROM placed_instances WHERE landlet_id = 'far-kept-landlet' AND template_id = 'far-kept-brick'").first()).n;
    expect(fourth.body.landlets[0]?.items ?? []).toHaveLength(left);
    expect(left).toBeLessThan(COUNT - 10);
  });
});

describe('a permanently closed seller (#3057, #5670)', () => {
  it('leaves their products out of a draft and of a published version', async () => {
    const tile = freshTile();
    const kept = await signupSeller('far-closed-kept-seller');
    const closing = await signupSeller('far-closed-gone-seller');
    const drafter = await signupAdmin('far-closed-drafter');
    const publisher = await signupAdmin('far-closed-publisher');
    await createTemplate('far-closed-kept', kept);
    await createTemplate('far-closed-gone', closing);
    await setupLandlet('far-closed-draft', tile.center, drafter);
    await setupLandlet('far-closed-published', { x: tile.center.x + 60, y: tile.center.y }, publisher);
    for (const [builder, landletId] of [[drafter, 'far-closed-draft'], [publisher, 'far-closed-published']]) {
      await place(builder, landletId, 'far-closed-kept');
      await place(builder, landletId, 'far-closed-gone', { x: 2 });
    }
    const versioned = await api('/landlets/far-closed-published/versions', publisher.session({ method: 'POST', body: JSON.stringify({ name: 'v1' }) }));
    expect(versioned.response.status).toBe(201);
    expect((await api(`/landlets/far-closed-published/versions/${versioned.body.version.versionId}/activate`, publisher.session({ method: 'POST' }))).response.status).toBe(200);
    expect(decodeFarPlacements((await readTile(tile)).body).landlets.map((landlet) => landlet.items.length)).toEqual([2, 2]);

    // The closed list is what the read checks (the seller's own row is gone by then; here it is only listed).
    await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, ?)').bind(closing.sellerId, 'far-closed-user').run();
    await invalidateFarPlacementCenters([{ center_x_m: tile.center.x, center_y_m: tile.center.y }]);
    const after = decodeFarPlacements((await readTile(tile)).body);
    expect(after.landlets.map((landlet) => landlet.items.map((item) => item.templateId))).toEqual([['far-closed-kept'], ['far-closed-kept']]);
  });
});

describe('a tile with more products than one visibility query takes (#5670)', () => {
  it('draws every visible product and leaves out the delisted ones, whichever query they fall in', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-many-seller');
    const builder = await signupAdmin('far-many-builder');
    await createTemplate('far-many-0', seller);
    await setupLandlet('far-many-landlet', tile.center, builder);
    // 170 products (three queries of 80): copies of the first catalog row, every seventh delisted.
    const COUNT = 170;
    const statements = [];
    for (let i = 1; i < COUNT; i += 1) {
      statements.push(env.DB.prepare(`
        INSERT INTO catalog_templates (template_id, name, category, subcategory, color, width_m, depth_m, height_m, price_cents, seller_id, metadata_json, delisted_at)
        SELECT ?, name || ?, category, subcategory, color, width_m, depth_m, height_m, price_cents, seller_id, metadata_json, ?
        FROM catalog_templates WHERE template_id = 'far-many-0'
      `).bind(`far-many-${i}`, ` ${i}`, i % 7 === 0 ? '2026-12-24T00:00:00Z' : null));
    }
    for (let i = 0; i < COUNT; i += 1) {
      statements.push(env.DB.prepare(`
        INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, z_m, rotation_z_rad)
        VALUES (?, 'far-many-landlet', ?, ?, 0, 0, 0)
      `).bind(`many-${i}`, `far-many-${i}`, i * 0.1));
    }
    for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));

    const { response, body } = await readTile(tile);
    expect(response.status).toBe(200);
    const decoded = decodeFarPlacements(body);
    const drawn = new Set(decoded.landlets[0].items.map((item) => item.templateId));
    const expected = new Set(Array.from({ length: COUNT }, (_, i) => i).filter((i) => i === 0 || i % 7 !== 0).map((i) => `far-many-${i}`));
    expect(drawn).toEqual(expected);
  });
});

// #4147: what far view draws for a lándlet is dropped when an admin returns it to the greenbelt, reassigns it, or
// deletes the builder who owns it, so an open Shop is not told a stale tile for up to a minute more.
describe('far placements are dropped when a lándlet is emptied (#4147)', () => {
  async function standing(name) {
    const tile = freshTile();
    const seller = await signupSeller(`${name}-seller`);
    const builder = await signupAdmin(`${name}-builder`);
    await createTemplate(`${name}-template`, seller);
    await setupLandlet(`${name}-landlet`, tile.center, builder);
    await place(builder, `${name}-landlet`, `${name}-template`);
    const first = await readTile(tile);
    expect(first.body.landlets[0].items).toHaveLength(1);
    expect((await readTile(tile)).response.headers.get('x-far-placements-cache')).toBe('hit');
    return { tile, builder };
  }

  it('Make greenbelt', async () => {
    const { tile } = await standing('far-greenbelt');
    const res = await api('/landlets/far-greenbelt-landlet/make-greenbelt', adminSession({ method: 'POST', body: '{}' }));
    expect(res.response.status).toBe(200);
    const after = await readTile(tile);
    expect(after.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(after.body.landlets ?? []).toHaveLength(0);
  });

  it('admin reassign-owner', async () => {
    const { tile } = await standing('far-reassign');
    const target = await signupBuilder('far-reassign-target');
    const res = await api('/landlets/far-reassign-landlet/reassign-owner', adminSession({
      method: 'POST', body: JSON.stringify({ ownerBuilderId: target.builderId }),
    }));
    expect(res.response.status).toBe(200);
    const after = await readTile(tile);
    expect(after.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(after.body.landlets ?? []).toHaveLength(0);
  });

  it('suspending a builder, and lifting it', async () => {
    const { tile, builder } = await standing('far-suspend');
    const suspended = await api('/auth/suspend-account', adminSession({
      method: 'POST', body: JSON.stringify({ email: builder.email, reason: 'far view test' }),
    }));
    expect(suspended.response.status).toBe(200);
    const during = await readTile(tile);
    expect(during.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(during.body.landlets ?? []).toHaveLength(0);
    const lifted = await api('/auth/unsuspend-account', adminSession({
      method: 'POST', body: JSON.stringify({ email: builder.email }),
    }));
    expect(lifted.response.status).toBe(200);
    const after = await readTile(tile);
    expect(after.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(after.body.landlets[0].items).toHaveLength(1);
  });

  it('finds the tile of every lándlet that places a product, for the writes that delist or remove it', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-centers-seller');
    const builder = await signupAdmin('far-centers-builder');
    await createTemplate('far-centers-template', seller);
    await setupLandlet('far-centers-landlet', tile.center, builder);
    await place(builder, 'far-centers-landlet', 'far-centers-template');
    expect(await farPlacementCentersForTemplates(env.DB, ['far-centers-template'])).toEqual([
      { center_x_m: tile.center.x, center_y_m: tile.center.y },
    ]);
    expect(await farPlacementCentersForTemplates(env.DB, ['no-such-template'])).toEqual([]);
    expect(await farPlacementCentersForTemplates(env.DB, [])).toEqual([]);
    expect((await readTile(tile)).response.headers.get('x-far-placements-cache')).toBe('miss');
    expect((await readTile(tile)).response.headers.get('x-far-placements-cache')).toBe('hit');
    await invalidateFarPlacementCenters(await farPlacementCentersForTemplates(env.DB, ['far-centers-template']));
    expect((await readTile(tile)).response.headers.get('x-far-placements-cache')).toBe('miss');
  });
  it('leaves out a priced product whose seller has no complete payout account, and draws it again once they do (#5160)', async () => {
    const tile = freshTile();
    const seller = await signupSeller('far-notonsale-seller');
    const builder = await signupAdmin('far-notonsale-builder');
    await createTemplate('far-notonsale-template', seller);
    await setupLandlet('far-notonsale-landlet', tile.center, builder);
    await place(builder, 'far-notonsale-landlet', 'far-notonsale-template');
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    try {
      const hidden = await readTile(tile);
      expect(hidden.body.landlets.flatMap((l) => l.items)).toHaveLength(0);
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_far', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
      await invalidateFarPlacementCenters(await farPlacementCentersForTemplates(env.DB, ['far-notonsale-template']));
      const shown = await readTile(tile);
      expect(shown.body.landlets.flatMap((l) => l.items)).toHaveLength(1);
    } finally {
      env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    }
  });
});

describe('a tile drawn from a draft is kept longer than one drawn from a published version (#5654)', () => {
  it('says five minutes for a lándlet never published, a minute once it has a version, and the same in a batch', async () => {
    expect(FAR_PLACEMENT_DRAFT_CACHE_TTL_S).toBeGreaterThan(FAR_PLACEMENT_CACHE_TTL_S);
    const draftTile = freshTile();
    const seller = await signupSeller('far-ttl-seller');
    const builder = await signupAdmin('far-ttl-builder');
    await createTemplate('far-ttl-template', seller);
    await setupLandlet('far-ttl-draft-landlet', draftTile.center, builder);
    await place(builder, 'far-ttl-draft-landlet', 'far-ttl-template');
    const draftRead = await readTile(draftTile);
    expect(draftRead.response.headers.get('x-far-placements-cache')).toBe('miss');
    expect(draftRead.response.headers.get('cache-control')).toBe(`public, max-age=${FAR_PLACEMENT_DRAFT_CACHE_TTL_S}`);
    expect(draftRead.body.landlets[0].items).toHaveLength(1);

    // The same tile asked for in a batch is built by the same path and kept as long.
    const batchTile = freshTile();
    const batchBuilder = await signupAdmin('far-ttl-batch-builder');
    await setupLandlet('far-ttl-batch-landlet', batchTile.center, batchBuilder);
    await place(batchBuilder, 'far-ttl-batch-landlet', 'far-ttl-template');
    const batch = await api(`/far-placements?tiles=${batchTile.x},${batchTile.y}`);
    expect(batch.response.status).toBe(200);
    const single = await readTile(batchTile);
    expect(single.response.headers.get('x-far-placements-cache')).toBe('hit');
    expect(single.response.headers.get('cache-control')).toBe(`public, max-age=${FAR_PLACEMENT_DRAFT_CACHE_TTL_S}`);

    // A tile with no draft in it keeps the minute (an empty tile, and a lándlet that has been published).
    const emptyRead = await readTile(freshTile());
    expect(emptyRead.response.headers.get('cache-control')).toBe(`public, max-age=${FAR_PLACEMENT_CACHE_TTL_S}`);
    const pubTile = freshTile();
    const pubBuilder = await signupAdmin('far-ttl-pub-builder');
    await setupLandlet('far-ttl-pub-landlet', pubTile.center, pubBuilder);
    await place(pubBuilder, 'far-ttl-pub-landlet', 'far-ttl-template');
    const saved = await api('/landlets/far-ttl-pub-landlet/versions', pubBuilder.session({ method: 'POST', body: JSON.stringify({ name: 'v1' }) }));
    expect(saved.response.status).toBe(201);
    const activated = await api(`/landlets/far-ttl-pub-landlet/versions/${saved.body.version.versionId}/activate`, pubBuilder.session({ method: 'POST' }));
    expect(activated.response.status).toBe(200);
    const pubRead = await readTile(pubTile);
    expect(pubRead.response.headers.get('cache-control')).toBe(`public, max-age=${FAR_PLACEMENT_CACHE_TTL_S}`);
    expect(pubRead.body.landlets[0].items).toHaveLength(1);
  });
});
