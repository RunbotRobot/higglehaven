// #5654 (leaf: the draft reads of an arrival): a lándlet that was never published is drawn near from its live draft, 100 placed copies a request,
// one row read per copy, and every shopper who arrives near it reads the whole draft again (19 calls and about 1,800 rows of the 2,800 an arrival
// costs once the far tile is warm, measured on the live site on 2026-12-25). A published lándlet already costs nothing after its first read
// (#5713). So Shop's read of a draft (`GET /api/instances?shop=1`) is kept at the Workers edge cache, per data centre, for a short while, the same
// device as the far tiles (#5716). The saving grows with the number of shoppers near the same draft, which is what a post that brings visitors does.
//
// What makes it safe to share one answer between shoppers:
//   * the answer is the same for everyone who may see it (it is a public list of what stands on a lándlet), and nothing in it is private;
//   * the lándlet's own builder is never served a cached copy and never fills one: they look at their own draft in Shop right after Build, and a
//     copy up to the TTL old would show them last minute's edit (the owner is told apart by their session, a few rows against about a hundred);
//   * Build's own reads do not send `shop=1`, so the editor never reads one;
//   * the flag can only ever turn a public, cacheable answer on: it cannot widen what is returned.
// The price is stated: a visitor sees another builder's edits to a draft lándlet up to SHOP_INSTANCES_CACHE_TTL_S late, per data centre (the far view
// already lags a draft by minutes). Switch it off with the Worker variable SHOP_INSTANCES_CACHE_TTL_S set to 0 (the tests and the e2e runner do, so
// a placement shows at once); set it to another whole number of seconds (at most 600) to change how long.
export const SHOP_INSTANCES_CACHE_TTL_S = 60;
const MAX_TTL_S = 600;

export function shopInstancesCacheTtlS(env) {
  const raw = env?.SHOP_INSTANCES_CACHE_TTL_S;
  if (raw === undefined || raw === null || raw === '') return SHOP_INSTANCES_CACHE_TTL_S;
  const seconds = Number(raw);
  return Number.isInteger(seconds) && seconds >= 0 ? Math.min(seconds, MAX_TTL_S) : SHOP_INSTANCES_CACHE_TTL_S;
}

export function shopInstancesCacheKey({ landletId, templateId, cursor, limit }) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (templateId) params.set('template', templateId);
  if (cursor) params.set('cursor', cursor);
  return new Request(`https://shop-instances.cache.invalid/${encodeURIComponent(landletId)}?${params.toString()}`);
}

// The cached answer as a response to send (or null). A broken cache only costs the read its query.
export async function readShopInstancesCache(key) {
  try {
    const cached = await caches.default.match(key);
    if (!cached) return null;
    const out = new Response(cached.body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    out.headers.set('x-shop-instances-cache', 'hit');
    return out;
  } catch {
    return null;
  }
}

export async function writeShopInstancesCache(key, bodyJson, ttlSeconds) {
  try {
    await caches.default.put(key, new Response(JSON.stringify(bodyJson), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${ttlSeconds}` },
    }));
  } catch {
    // an unavailable cache only costs the next read a query
  }
}
