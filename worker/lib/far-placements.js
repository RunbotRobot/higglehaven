// #3417 (5/7 of #3412, "Everything built is always shown as itself"): a
// read-only, public endpoint that returns, for one tile of the world, every
// landlet's placements in the compact form of far-placements-encoding.js, so
// the client can draw distant landlets from tiny shared product models (6/7)
// without one full instance-list request per landlet.
//
// What it returns is exactly what a shopper sees up close, derived from data
// the server already holds and nothing the client supplies:
//   * a landlet with an active (published) version shows that version's frozen
//     copy; one that was never published shows its live draft (the same rule
//     the Shop loader applies, src/shop/presenceAndContent.js);
//   * a suspended builder's landlet is empty, a suspended or permanently
//     closed seller's products are left out (AGENTS.md "Nothing that isn't
//     actively for sale is visible to shoppers or builders"), and so are
//     delisted products (#3279);
//   * a placed product whose catalog row is gone is left out (nothing to draw).
//
// Tiles are fixed squares of FAR_PLACEMENT_TILE_M metres keyed by their landlet
// centres, so a landlet belongs to exactly one tile and the response for a tile
// can be cached and invalidated by tile.
//
// Cache: the Workers edge cache (caches.default), keyed by tile, no extra
// binding and no free-tier quota. A hit costs no D1 query. It is per data
// centre, so an explicit invalidation (invalidateFarPlacementsAt) reaches the
// data centre handling the write and every other one expires within
// FAR_PLACEMENT_CACHE_TTL_S; that bounded lag is the stated price of a global
// cache with no purge fan-out. See docs/API.md "Far placements".
import { onSaleCondition } from './payouts-to-charge.js';
import { json, HttpError } from './http.js';
import { builderNotSuspendedSql } from './auth.js';
import { encodeFarPlacements } from './far-placements-encoding.js';

export const FAR_PLACEMENT_TILE_M = 512;
export const FAR_PLACEMENT_CACHE_TTL_S = 60;
// #5654: a tile that draws any lándlet from its draft (one never published) is kept longer. A draft has no id to key a copy by
// (it changes in place and its writes do not drop the tile), so each build reads every placed copy again, about two rows a
// copy: 3,420 rows for one lándlet of 1,658 products on 2026-12-25. An open Shop asks for a tile every two minutes, so with a
// minute's cache nearly every ask was a build; with five minutes the asks of everyone in a data centre share one. The price is
// the draft's far view lagging a builder's edits by up to this long (nobody sees another builder's draft up close, and a
// published lándlet is not affected: its tile keeps the minute).
export const FAR_PLACEMENT_DRAFT_CACHE_TTL_S = 5 * 60;
// A world radius of 20,000 m (the e2e "large world") is about 80 tiles each way.
const MAX_TILE_INDEX = 1000;

const cacheKeyFor = (tileX, tileY) => new Request(`https://far-placements.cache.invalid/tile/${tileX}/${tileY}`);

export function farPlacementTileFor(centerXM, centerYM) {
  return { x: Math.floor(centerXM / FAR_PLACEMENT_TILE_M), y: Math.floor(centerYM / FAR_PLACEMENT_TILE_M) };
}

// Drop the cached tile that holds a landlet centred at (centerXM, centerYM).
// Best effort and never throws: a cache problem must not fail the write that
// called it. Reaches this data centre only (see the header comment).
export async function invalidateFarPlacementsAt(centerXM, centerYM) {
  try {
    const tile = farPlacementTileFor(centerXM, centerYM);
    await caches.default.delete(cacheKeyFor(tile.x, tile.y));
  } catch {
    // ignore
  }
}

// #4147: the same drop for landlets known only by id (a release, a transfer, a removal of a whole account's
// lándlets). Their centres are read here, after the write, since the callers have ids not rows.
export async function invalidateFarPlacementsForLandlets(db, landletIds) {
  try {
    const ids = [...new Set((landletIds || []).filter(Boolean))];
    if (ids.length === 0) return;
    const { results } = await db.prepare(
      `SELECT center_x_m, center_y_m FROM landlets WHERE landlet_id IN (${ids.map(() => '?').join(',')})`,
    ).bind(...ids).all();
    await Promise.all(results.map((row) => invalidateFarPlacementsAt(row.center_x_m, row.center_y_m)));
  } catch {
    // ignore: best effort, like invalidateFarPlacementsAt
  }
}

// #4147: the same drop for every lándlet an account's suspension (or its lifting) changes what shoppers see
// of: the lándlets its builder owns (a suspended builder's lándlet is empty) and every lándlet that places one
// of its seller's products (a suspended seller's products are left out). Published copies and live drafts both.
export async function farPlacementCentersForUser(db, userId) {
  try {
    const { results } = await db.prepare(`
      SELECT DISTINCT l.center_x_m, l.center_y_m FROM landlets l
      WHERE l.owner_builder_id IN (SELECT builder_id FROM builders WHERE user_id = ?)
         OR EXISTS (
           SELECT 1 FROM placed_instances i
           JOIN catalog_templates t ON t.template_id = i.template_id
           JOIN sellers s ON s.seller_id = t.seller_id
           WHERE i.landlet_id = l.landlet_id AND s.user_id = ?)
         OR EXISTS (
           SELECT 1 FROM version_instances vi
           JOIN catalog_templates t ON t.template_id = vi.template_id
           JOIN sellers s ON s.seller_id = t.seller_id
           WHERE vi.version_id = l.active_version_id AND s.user_id = ?)
    `).bind(userId, userId, userId).all();
    return results;
  } catch {
    return [];
  }
}

export async function invalidateFarPlacementsForUser(db, userId) {
  await invalidateFarPlacementCenters(await farPlacementCentersForUser(db, userId));
}

// #4147: the same drop for every lándlet that places one of these products, read BEFORE a write that removes
// the placements (the rows are gone afterwards) or after one that only changes what the product may show
// (delisting).
export async function farPlacementCentersForTemplates(db, templateIds) {
  try {
    const ids = [...new Set((templateIds || []).filter(Boolean))];
    if (ids.length === 0) return [];
    const marks = ids.map(() => '?').join(',');
    const { results } = await db.prepare(`
      SELECT DISTINCT l.center_x_m, l.center_y_m FROM landlets l
      WHERE EXISTS (SELECT 1 FROM placed_instances i WHERE i.landlet_id = l.landlet_id AND i.template_id IN (${marks}))
         OR EXISTS (SELECT 1 FROM version_instances vi WHERE vi.version_id = l.active_version_id AND vi.template_id IN (${marks}))
    `).bind(...ids, ...ids).all();
    return results;
  } catch {
    return [];
  }
}

export async function invalidateFarPlacementCenters(centers) {
  await Promise.all((centers || []).map((row) => invalidateFarPlacementsAt(row.center_x_m, row.center_y_m)));
}

// Whether a placed product may be drawn for a shopper: the catalog row exists,
// is not delisted, and its seller is neither suspended nor permanently closed
// (the predicates #3033 and #3057 apply to the published-version read).
// #5160: and not "not on sale yet" (a priced product whose seller has no complete payout account), the same definition the
// catalog list uses; the rule's own switch turns it off. The tile is cached for FAR_PLACEMENT_CACHE_TTL_S, so a seller
// finishing payouts shows again within that lag.
// #5670: asked once for each product a tile places, not once for every placed copy. As a clause on every row it read
// about four rows a copy (the catalog row, its seller twice, the closed list): 28,700 rows for the fleet's lándlet of
// 5,450 bricks of three products, and a far tile is built again whenever its minute in the cache has passed.
const VISIBLE_TEMPLATES_PER_QUERY = 80; // D1 takes at most 100 bound values a statement
async function visibleTemplateIds(db, templateIds, env) {
  const onSale = onSaleCondition(env, null, 't');
  const visible = new Set();
  for (let at = 0; at < templateIds.length; at += VISIBLE_TEMPLATES_PER_QUERY) {
    const ids = templateIds.slice(at, at + VISIBLE_TEMPLATES_PER_QUERY);
    const { results } = await db.prepare(`
      SELECT t.template_id FROM catalog_templates t
      WHERE t.template_id IN (${ids.map(() => '?').join(',')}) AND t.delisted_at IS NULL
        ${onSale ? `AND ${onSale.sql}` : ''}
        AND NOT EXISTS (
          SELECT 1 FROM sellers s
          JOIN account_suspensions a ON a.user_id = s.user_id AND a.lifted_at IS NULL AND a.escalated_at IS NULL
          WHERE s.seller_id = t.seller_id
        )
        AND NOT EXISTS (SELECT 1 FROM closed_sellers c WHERE c.seller_id = t.seller_id)
    `).bind(...ids).all();
    for (const row of results) visible.add(row.template_id);
  }
  return visible;
}

const INSTANCE_COLUMNS = 'i.template_id, i.x_m, i.y_m, i.z_m, i.rotation_x_rad, i.rotation_y_rad, i.rotation_z_rad, i.scale, i.crop_json';
const INSTANCE_FIELDS = ['template_id', 'x_m', 'y_m', 'z_m', 'rotation_x_rad', 'rotation_y_rad', 'rotation_z_rad', 'scale', 'crop_json'];

// #5670: where a published version put each product never changes once the version exists (rows are only ever added
// with a new version id; what may change is whether a product may be shown, asked afresh above). So a version's
// placements are kept in the edge cache under the version's id, as plain arrays in INSTANCE_FIELDS order, and building
// a tile again reads none of them: the fleet's published lándlet was 5,450 of the rows of every rebuild. Publishing
// makes a new id, so nothing here is ever invalidated; an entry just expires.
export const FAR_VERSION_CACHE_TTL_S = 24 * 60 * 60;
const VERSIONS_PER_QUERY = 80; // D1 takes at most 100 bound values a statement
const versionCacheKeyFor = (versionId) => new Request(`https://far-placements.cache.invalid/version/${encodeURIComponent(versionId)}`);

async function versionPlacements(db, versionIds) {
  const cache = caches.default;
  const out = new Map();
  const missing = [];
  for (const versionId of versionIds) {
    let cached = null;
    try { cached = await cache.match(versionCacheKeyFor(versionId)); } catch { cached = null; }
    const rows = cached ? await cached.json().catch(() => null) : null;
    if (Array.isArray(rows)) out.set(versionId, rows);
    else missing.push(versionId);
  }
  for (let at = 0; at < missing.length; at += VERSIONS_PER_QUERY) {
    const ids = missing.slice(at, at + VERSIONS_PER_QUERY);
    const { results } = await db.prepare(`
      SELECT i.version_id, ${INSTANCE_COLUMNS} FROM version_instances i
      WHERE i.version_id IN (${ids.map(() => '?').join(',')})
      ORDER BY i.version_id, i.template_id, i.x_m, i.y_m, i.z_m
    `).bind(...ids).all();
    for (const versionId of ids) out.set(versionId, []);
    for (const row of results) out.get(row.version_id).push(INSTANCE_FIELDS.map((field) => row[field]));
    for (const versionId of ids) {
      const response = json(out.get(versionId));
      response.headers.set('cache-control', `public, max-age=${FAR_VERSION_CACHE_TTL_S}`);
      try { await cache.put(versionCacheKeyFor(versionId), response); } catch { /* an unavailable cache only costs the next build a query */ }
    }
  }
  return out;
}

async function loadTileRows(db, tile, env) {
  const minX = tile.x * FAR_PLACEMENT_TILE_M;
  const minY = tile.y * FAR_PLACEMENT_TILE_M;
  const inTile = 'l.center_x_m >= ?1 AND l.center_x_m < ?2 AND l.center_y_m >= ?3 AND l.center_y_m < ?4';
  const bounds = [minX, minX + FAR_PLACEMENT_TILE_M, minY, minY + FAR_PLACEMENT_TILE_M];
  // The lándlets with a published version (their placements come from versionPlacements), and the rows of the drafts.
  const { results: published } = await db.prepare(`
    SELECT l.landlet_id AS landlet_id, l.center_x_m AS cx, l.center_y_m AS cy, l.active_version_id AS version_id FROM landlets l
    WHERE ${inTile} AND l.active_version_id IS NOT NULL AND ${builderNotSuspendedSql('l.owner_builder_id')}
  `).bind(...bounds).all();
  const { results: draftRows } = await db.prepare(`
    SELECT l.landlet_id AS landlet_id, l.center_x_m AS cx, l.center_y_m AS cy, ${INSTANCE_COLUMNS} FROM landlets l
    JOIN placed_instances i ON i.landlet_id = l.landlet_id
    WHERE ${inTile} AND l.active_version_id IS NULL AND ${builderNotSuspendedSql('l.owner_builder_id')}
    ORDER BY l.landlet_id, i.template_id, i.x_m, i.y_m, i.z_m
  `).bind(...bounds).all();
  const versions = published.length > 0 ? await versionPlacements(db, published.map((landlet) => landlet.version_id)) : new Map();
  // One group of rows a lándlet, each already in order; the groups in the order of their lándlet's id, as one query gave them.
  const groups = [];
  for (const landlet of published) {
    const placements = versions.get(landlet.version_id) ?? [];
    if (placements.length === 0) continue;
    groups.push({
      landletId: landlet.landlet_id,
      rows: placements.map((values) => {
        const row = { landlet_id: landlet.landlet_id, cx: landlet.cx, cy: landlet.cy };
        INSTANCE_FIELDS.forEach((field, index) => { row[field] = values[index]; });
        return row;
      }),
    });
  }
  let group = null;
  for (const row of draftRows) {
    if (!group || group.landletId !== row.landlet_id) { group = { landletId: row.landlet_id, rows: [] }; groups.push(group); }
    group.rows.push(row);
  }
  groups.sort((a, b) => (a.landletId < b.landletId ? -1 : a.landletId > b.landletId ? 1 : 0));
  const rows = groups.flatMap((entry) => entry.rows);
  const fromDraft = draftRows.length > 0;
  if (rows.length === 0) return { rows, fromDraft };
  const visible = await visibleTemplateIds(db, [...new Set(rows.map((row) => row.template_id))], env);
  return { rows: rows.filter((row) => visible.has(row.template_id)), fromDraft };
}

function parseTile(url) {
  const raw = url.searchParams.get('tile');
  const match = typeof raw === 'string' ? raw.match(/^(-?\d{1,4}),(-?\d{1,4})$/) : null;
  if (!match) throw new HttpError('tile must be "x,y" (whole numbers)', 400);
  const tile = { x: Number(match[1]), y: Number(match[2]) };
  if (Math.abs(tile.x) > MAX_TILE_INDEX || Math.abs(tile.y) > MAX_TILE_INDEX) throw new HttpError('tile is outside the world', 400);
  return tile;
}

const withCacheHeader = (response, state) => {
  const out = new Response(response.body, response);
  out.headers.set('x-far-placements-cache', state);
  return out;
};

// #5670: at most this many tiles in one request.
export const MAX_TILES_PER_REQUEST = 16;

function parseTiles(url) {
  const raw = url.searchParams.get('tiles');
  const parts = typeof raw === 'string' && raw.length > 0 ? raw.split(';') : [];
  if (parts.length === 0 || parts.length > MAX_TILES_PER_REQUEST) {
    throw new HttpError(`tiles must be 1 to ${MAX_TILES_PER_REQUEST} tiles as "x,y;x,y"`, 400);
  }
  return parts.map((part) => {
    const match = part.match(/^(-?\d{1,4}),(-?\d{1,4})$/);
    if (!match) throw new HttpError('each tile must be "x,y" (whole numbers)', 400);
    const tile = { x: Number(match[1]), y: Number(match[2]) };
    if (Math.abs(tile.x) > MAX_TILE_INDEX || Math.abs(tile.y) > MAX_TILE_INDEX) throw new HttpError('tile is outside the world', 400);
    return tile;
  });
}

const tileTtlSeconds = (fromDraft) => (fromDraft ? FAR_PLACEMENT_DRAFT_CACHE_TTL_S : FAR_PLACEMENT_CACHE_TTL_S);

// One tile's body, from the edge cache or built and cached (the same path for a single read and a batch).
async function readTileBody(db, tile, env) {
  const cache = caches.default;
  const key = cacheKeyFor(tile.x, tile.y);
  const cached = await cache.match(key);
  if (cached) return { body: await cached.json(), state: 'hit' };
  const { rows, fromDraft } = await loadTileRows(db, tile, env);
  const body = encodeFarPlacements({ x: tile.x, y: tile.y, sizeM: FAR_PLACEMENT_TILE_M }, rows);
  const response = json(body);
  response.headers.set('cache-control', `public, max-age=${tileTtlSeconds(fromDraft)}`);
  try {
    await cache.put(key, response.clone());
  } catch {
    // an unavailable cache only costs the next read a query
  }
  return { body, state: 'miss' };
}

export async function handleFarPlacements(request, db, url, env) {
  if (request.method !== 'GET') return json({ error: 'Not found' }, 404);
  // #5670: `?tiles=x,y;x,y` answers { tiles: [body, ...] } in the order asked, each from the same cache as a single read.
  // Tiles are read one after another (never a burst of D1 queries), and the whole answer is cached for no longer than a tile.
  if (url.searchParams.has('tiles')) {
    const tiles = parseTiles(url);
    const bodies = [];
    let misses = 0;
    for (const tile of tiles) {
      const read = await readTileBody(db, tile, env);
      bodies.push(read.body);
      if (read.state === 'miss') misses += 1;
    }
    const response = json({ tiles: bodies });
    response.headers.set('x-far-placements-cache', misses === 0 ? 'hit' : `miss:${misses}`);
    return response;
  }
  const tile = parseTile(url);
  const cache = caches.default;
  const key = cacheKeyFor(tile.x, tile.y);

  const cached = await cache.match(key);
  if (cached) return withCacheHeader(cached, 'hit');

  const { rows, fromDraft } = await loadTileRows(db, tile, env);
  const body = encodeFarPlacements({ x: tile.x, y: tile.y, sizeM: FAR_PLACEMENT_TILE_M }, rows);
  const response = json(body);
  response.headers.set('cache-control', `public, max-age=${tileTtlSeconds(fromDraft)}`);
  try {
    await cache.put(key, response.clone());
  } catch {
    // an unavailable cache only costs the next read a query
  }
  return withCacheHeader(response, 'miss');
}
