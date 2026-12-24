// #5678: a person who arrives at a large lándlet saw an empty field for as long as its real content took to build, because the
// far view waited (four seconds, then for the world's work queue to be quiet) and nothing stood in for the lot meanwhile. Now
// the far models of a lándlet that is still arriving go up first. Here the lot's real content is held back for eight seconds
// (its version is answered late), and the far models must be standing well inside that time; when the real content has arrived
// the far view lets the lot go. 390x844.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Arriving Far First Tester';
const TEMPLATE_ID = 'placeholder-chair';
const HOLD_MS = 8000;

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const fetchJson = (path, options) => page.evaluate(async ([p, opts]) => {
  const res = await fetch(p, opts);
  return { status: res.status, body: await res.json().catch(() => ({})) };
}, [path, options]);
const post = (path, body) => fetchJson(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

// A lándlet of the tester's own with a dozen large chairs on it, published, so Shop draws it and the far view knows it.
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);
const me = (await fetchJson('/api/builders/me')).body.builder;
const landlet = (await fetchJson(`/api/landlets?status=claimed&ownerBuilderId=${encodeURIComponent(me.builderId)}&limit=100`)).body.landlets[0];
const instances = Array.from({ length: 12 }, (_, i) => ({
  instanceId: `arriving-far-first-${i}`, landletId: landlet.landletId, templateId: TEMPLATE_ID,
  x: -8 + (i % 4) * 5, y: -6 + Math.floor(i / 4) * 5, z: 0, rotationX: 0, rotationY: 0, rotationZ: 0, scale: 4,
}));
const placed = await post('/api/instances/batch', { instances });
check(placed.status === 201 || placed.status === 200, `the chairs are placed (${placed.status})`);
const version = (await post(`/api/landlets/${landlet.landletId}/versions`)).body.version;
const activated = await post(`/api/landlets/${landlet.landletId}/versions/${version.versionId}/activate`);
check(activated.status === 200, `the version is published (${activated.status})`);

// The lot's real content is answered late: for that long the lot is "arriving". Shop opens at the tester's own lot, so the
// version is asked for during start-up; the page itself notes when the far view first drew the lot (the same clock as below).
let heldAt = null;
await page.route(`**/api/landlets/${landlet.landletId}/versions/*`, async (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  heldAt ??= Date.now();
  await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
  await route.continue().catch(() => {});
});
await page.addInitScript(() => {
  window.__farFirst = { tilesAt: null, upAt: null };
  setInterval(() => {
    const stats = window.__shopFarViewStats?.();
    if (!stats) return;
    if (window.__farFirst.tilesAt === null && stats.tiles > 0) window.__farFirst.tilesAt = Date.now();
    if (window.__farFirst.upAt === null && (stats.plan?.instances ?? 0) >= 12 && stats.products >= 1) window.__farFirst.upAt = Date.now();
  }, 50);
});

await page.reload({ waitUntil: 'domcontentloaded' });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 30000 });

// The far models of the lot stand while its real content is still held back.
await page.waitForFunction(() => window.__farFirst?.upAt !== null, null, { timeout: HOLD_MS + 15000, polling: 100 }).catch(() => {});
const noted = await page.evaluate(() => window.__farFirst);
const farStats = await page.evaluate(() => window.__shopFarViewStats?.() ?? null);
const upAfterAskMs = noted.upAt === null || heldAt === null ? null : noted.upAt - heldAt;
console.log(`NOTE: the real content was asked for and held ${HOLD_MS} ms; far tiles read ${noted.tilesAt === null ? 'never' : noted.tilesAt - heldAt} ms after that, far models standing ${upAfterAskMs} ms after it: ${JSON.stringify(farStats)}`);
check(heldAt !== null, 'the lot was asked for');
check(noted.upAt !== null, `the lot's far models stood (${JSON.stringify(farStats?.plan)})`);
// Measured locally: 0.8 s with the far view going up first, 5.3 s without (its four-second start, then a tile and a model).
check(upAfterAskMs !== null && upAfterAskMs < 3500, `and they stood while the real content was still on its way, sooner than the far view's old four-second start allows (${upAfterAskMs} ms into the ${HOLD_MS} ms hold)`);

// When the real content has arrived out of its fog, the far view lets the lot go (its copies are hidden in the same frame).
const letGo = await page.waitForFunction(() => {
  const plan = window.__shopFarViewStats?.()?.plan;
  return !!plan && plan.skippedLoaded >= 1 && plan.instances === 0;
}, null, { timeout: HOLD_MS + 30000, polling: 250 }).then(() => true).catch(() => false);
check(letGo, `once the real chairs have arrived the far view draws none of them (${JSON.stringify(await page.evaluate(() => window.__shopFarViewStats?.()?.plan ?? null))})`);
const drawn = await page.evaluate(() => window.__testShopDrawStats());
check(drawn.triangles > 0, `and the real content is drawn (${drawn.triangles} triangles)`);

await finish(browser, { pass, label: '#5678: an arriving lándlet shows its far models first, then the real thing', errors });
