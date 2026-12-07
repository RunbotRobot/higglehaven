// #5030: a rigged model (an avatar bought and placed as an item) placed in Build. Its copy shared the cached original's
// bones, so the figure was drawn at the origin, away from where it was placed and from its selection box, and a tap on it
// found nothing: once deselected it could not be selected again. The placed model is now drawn where it stands, so a tap on
// it selects it, again after deselecting, and the item can be removed by touch. Phone width, real mouse events.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_PATH = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-rigged-avatar.glb');
const LABEL = 'Placed Rigged Tester';
const PRODUCT = 'Placed Rigged Product';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#seller-close-btn');
await page.waitForTimeout(300);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

async function pageFetchJson(p, options) {
  return page.evaluate(async ([u, o]) => {
    const res = await fetch(u, o);
    return { status: res.status, body: await res.json() };
  }, [p, options]);
}
const { body: sellerMe } = await pageFetchJson('/api/sellers/me');

const form = new FormData();
form.append('file', new Blob([await fs.readFile(MODEL_PATH)], { type: 'model/gltf-binary' }), 'placed-rigged.glb');
const upload = await (await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: form })).json();
const sess = (await page.context().cookies()).find((c) => c.name === 'hh_session');
const templateRes = await fetch(`${BASE_URL}/api/catalog`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie: sess ? `hh_session=${sess.value}` : '' },
  body: JSON.stringify({
    name: PRODUCT, category: 'placeholder', color: '#999999',
    dimensions: { width: 1, depth: 1, height: 1 },
    sellerId: sellerMe.seller.sellerId, modelUrl: upload.modelUrl, modelSizeBytes: upload.sizeBytes, priceCents: 500,
  }),
});
const template = (await templateRes.json()).template;
const { body: builders } = await pageFetchJson('/api/builders');
const me = builders.builders.find((b) => b.label === LABEL);
const { body: lands } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${me.builderId}&limit=100`);
const landlet = lands.landlets[0];
const placed = await pageFetchJson('/api/instances', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId: `rigged-${crypto.randomUUID()}`, landletId: landlet.landletId, templateId: template.templateId, x: 3, y: 2 }), // off the origin: unfixed, the figure was drawn at the origin
});
check(placed.status === 201, `the rigged model is placed (${placed.status})`);

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: false });
await page.waitForTimeout(2500);

const itemName = async () => ((await page.textContent('#item-card-name').catch(() => '')) || '').trim();
const spotOf = () => page.evaluate(() => window.__testProductScreenPositions()[0]);
let spot = await spotOf();
check(!!spot, 'the placed item has a screen position in Build');
await page.screenshot({ path: process.env.E2E_SHOT_DIR ? path.join(process.env.E2E_SHOT_DIR, 'rigged-placed.png') : '/tmp/rigged-placed.png' });

// Tapping where the item stands selects it.
await page.mouse.click(spot.x, spot.y);
await page.waitForTimeout(600);
check((await itemName()).includes(PRODUCT), `a tap on the placed model selects it (card reads "${await itemName()}")`);

// The selection box and the drawn figure agree: a tap on the box's centre is a hit on the item's body.
const hit = await page.evaluate(([x, y]) => window.__testSelectedItemHitAt(x, y), [spot.x, spot.y]);
check(hit === true, 'a point on the selected item is on its body');

// Deselect with a tap on empty ground, then select it again.
await page.mouse.click(30, 780);
await page.waitForTimeout(600);
check((await itemName()) === '' || !(await itemName()).includes(PRODUCT), 'a tap on empty ground deselects it');
spot = await spotOf();
await page.mouse.click(spot.x, spot.y);
await page.waitForTimeout(600);
check((await itemName()).includes(PRODUCT), `the placed model can be selected again after deselecting (card reads "${await itemName()}")`);

await finish(browser, { pass, label: 'Placed rigged model draws where it stands and stays selectable (#5030)', errors });
