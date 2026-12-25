// #5707: Undo straight after a large Delete re-creates the products with the same ids while the removals are still going out a hundred to a
// request. A creation that overtook its own removal is refused as already existing, then the removal lands, and those products are gone
// from the server while still standing in the builder's scene (lost on the next reload). Undo now sends its creations only after the saves
// already in flight have settled. Here every DELETE is held longer than any POST, which is the order that used to lose products; the
// server must end with all of them. 300 products, three batches of a hundred each way.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'UndoWaitsTester';
const COUNT = 300;
const DELETE_HOLD_MS = 1500;

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

async function pageFetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }, [pathAndQuery, options]);
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { body: buildersBody } = await pageFetchJson('/api/builders');
const builder = buildersBody.builders.find((b) => b.label === LABEL);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`);
const landletId = landletsBody.landlets[0].landletId;

const instances = Array.from({ length: COUNT }, (_, i) => ({
  instanceId: `undo-waits-${i}`,
  landletId,
  templateId: 'placeholder-tree',
  x: 1 + (i % 30) * 0.2,
  y: 1 + Math.floor(i / 30) * 0.2,
}));
const statuses = [];
for (let i = 0; i < COUNT; i += 100) {
  statuses.push((await pageFetchJson('/api/instances/batch', json({ instances: instances.slice(i, i + 100) }))).status);
}

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: false });
await page.waitForSelector('#account-menu-toggle', { timeout: 10000 });
await page.waitForFunction((n) => window.__testProductScreenPositions().length === n, COUNT, { timeout: 90000 });

// From here every removal request is held; creations go through at once. Without the wait, Undo's creations would reach the server first.
const order = [];
await page.route('**/api/instances/batch', async (route) => {
  const method = route.request().method();
  if (method === 'DELETE') {
    order.push('delete-start');
    await new Promise((resolve) => setTimeout(resolve, DELETE_HOLD_MS));
    await route.continue();
    order.push('delete-done');
  } else {
    if (method === 'POST') order.push('post');
    await route.continue();
  }
});

await page.evaluate(() => window.__testSelectAllProducts());
await page.click('#delete-item');
await page.waitForFunction(() => window.__testProductScreenPositions().length === 0, null, { timeout: 30000 });
await page.waitForFunction(() => !document.getElementById('undo-btn').disabled, null, { timeout: 30000 });
await page.click('#undo-btn');
await page.waitForFunction((n) => window.__testProductScreenPositions().length === n, COUNT, { timeout: 90000 });

// Let every request settle, then read the server.
await page.waitForTimeout(DELETE_HOLD_MS * 4 + 3000);
let serverCount = 0;
let cursor = null;
for (let guard = 0; guard < 30; guard++) {
  const { body } = await pageFetchJson(`/api/instances?landletId=${encodeURIComponent(landletId)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  serverCount += body.instances.length;
  cursor = body.nextCursor || null;
  if (!cursor) break;
}
const sceneCount = await page.evaluate(() => window.__testProductScreenPositions().length);
const firstPost = order.indexOf('post');
const lastDeleteDone = order.lastIndexOf('delete-done');
console.log(`seeded ${COUNT} (statuses ${statuses.join(',')}); scene ${sceneCount}; server ${serverCount}; request order: ${order.join(' ')}`);

const pass =
  statuses.every((s) => s === 201) &&
  sceneCount === COUNT &&
  serverCount === COUNT &&
  firstPost > lastDeleteDone && // the creations went out only after every removal had landed
  errors.filter((e) => !/Failed to load resource/.test(e)).length === 0;
await finish(browser, { pass, label: '#5707: Undo after a large Delete waits for the removals before it re-creates', errors });
