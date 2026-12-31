// #5286 slice 4: the seller's own photos behind More on a product's card. A product with photos shows "Photos from the seller"
// inside More (the card itself is the same size until More opens); a tap opens one large over the world with its close button in
// the upper right; Escape closes the photo and leaves the card open; a product with no photos shows no photo block.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Card Photos Tester';
const VIEWPORT = { width: 390, height: 844 };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: VIEWPORT });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#seller-close-btn');
await page.waitForTimeout(300);

async function pageFetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }, [pathAndQuery, options]);
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { body: sellerMeBody } = await pageFetchJson('/api/sellers/me');
const modelForm = new FormData();
modelForm.append('file', new Blob([await fs.readFile(CRATE_MODEL_PATH)], { type: 'model/gltf-binary' }), 'product-card-crate.glb');
const modelUploadRes = await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: modelForm });
const modelUpload = await modelUploadRes.json();
if (modelUploadRes.status !== 200 && modelUploadRes.status !== 201) throw new Error(`model upload failed (${modelUploadRes.status})`);
const sessionCookie = (await page.context().cookies()).find((c) => c.name === 'hh_session');
async function createTemplate(fields) {
  const res = await fetch(`${BASE_URL}/api/catalog`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: sessionCookie ? `hh_session=${sessionCookie.value}` : '' },
    body: JSON.stringify({
      category: 'placeholder', color: '#8899aa',
      dimensions: { width: 1.2, depth: 1.2, height: 1.2 },
      sellerId: sellerMeBody.seller.sellerId, modelUrl: modelUpload.modelUrl, modelSizeBytes: modelUpload.sizeBytes,
      ...fields,
    }),
  });
  const body = await res.json();
  if (res.status !== 200 && res.status !== 201) throw new Error(`catalog template create failed (${res.status}): ${JSON.stringify(body)}`);
  return body.template.templateId;
}
// #5258: the first product also has a description (four lines, so the card's two-line cut shows) and two detail rows of its seller's own.
const DESCRIPTION = 'Line one of the description.\nLine two of the description.\nLine three of the description.\nLine four of the description.';
const forSaleTemplate = await createTemplate({ name: 'Card Crate', priceCents: 0, metadata: { description: DESCRIPTION, specs: [{ label: 'Material', value: 'oak' }, { label: 'Voltage', value: '120 V' }] } });
const soldOutTemplate = await createTemplate({ name: 'Card Crate Plain', priceCents: 0 });
// A third product with one short sentence and a detail row: its description fits the card's face whole.
const SHORT_DESCRIPTION = 'A crate.';
const shortTemplate = await createTemplate({ name: 'Card Crate Short', priceCents: 0, metadata: { description: SHORT_DESCRIPTION, specs: [{ label: 'Material', value: 'pine' }] } });

// #5286: the first product has two of its seller's photos, added through the real route; the second has none.
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_1X1_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
for (const imageDataUrl of [PNG_1X1, PNG_1X1_B]) {
  const added = await fetch(`${BASE_URL}/api/catalog/${forSaleTemplate}/photos`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `hh_session=${(await page.context().cookies()).find((c) => c.name === 'hh_session').value}` }, body: JSON.stringify({ imageDataUrl }) });
  if (added.status !== 201) throw new Error(`adding a photo failed (${added.status})`);
}

const { body: buildersBody } = await pageFetchJson('/api/builders');
const builder = buildersBody.builders.find((b) => b.label === LABEL);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`);
const landlet = landletsBody.landlets[0];

// Two products 1.6 m apart: close together on purpose.
const FOR_SALE_ID = 'card-photos-with';
const SOLD_OUT_ID = 'card-photos-without';
const SHORT_ID = 'card-photos-short';
const batch = (await pageFetchJson('/api/instances/batch', json({
  instances: [
    { instanceId: FOR_SALE_ID, landletId: landlet.landletId, templateId: forSaleTemplate, x: 0, y: 0 },
    { instanceId: SOLD_OUT_ID, landletId: landlet.landletId, templateId: soldOutTemplate, x: 1.6, y: 0 },
    { instanceId: SHORT_ID, landletId: landlet.landletId, templateId: shortTemplate, x: -6, y: 4 }, // off to one side; its card is opened by the page's hook
  ],
}))).status;
console.log('seeded two products:', batch);

// The page's catalog was fetched before these products existed.
await page.reload();
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 30000 });
await page.waitForTimeout(1000);

// A fresh Shop-mode spawn keeps overwriting the avatar's position until real
// navigation input first arrives; the same release gesture other Shop e2es use.
const joystickBox = await shopStickBox(page);
const joystickX = joystickBox.x + joystickBox.width / 2;
const joystickY = joystickBox.y + joystickBox.height / 2;
await page.mouse.move(joystickX, joystickY);
await page.mouse.down();
await page.mouse.move(joystickX + 25, joystickY, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();
await page.waitForTimeout(100);

// E2E_SHOT_DIR=<dir> saves a screenshot at each stage (for a PR description).
const shot = async (name) => {
  if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: path.join(process.env.E2E_SHOT_DIR, `product-card-${name}.png`) });
};

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const cx = landlet.center.x;
const cy = landlet.center.y;
const moveTo = ([x, y]) => page.evaluate(([px, py]) => {
  window.__testTeleportShopAvatar(px, py, 0);
  window.__testForceShopProximityCheck();
}, [x, y]);
const screenPoint = (id) => page.evaluate((instanceId) => window.__testShopScreenPointOfInstance(instanceId), id);
const cardRect = () => page.evaluate(() => {
  const el = document.getElementById('product-card');
  if (!el || el.hidden) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, side: el.dataset.side, edge: el.dataset.edge, state: el.dataset.state };
});
const cardOpen = async () => (await cardRect()) !== null;
// #4693: a fold is checked by waiting for it (up to 4 s), not by sleeping a fixed 300 to 400 ms first, which a loaded CI
// runner's frame rate could outrun (the card folding away failed attempt 1 and passed on retry).
const waitFolded = () => page.waitForFunction(() => {
  const el = document.getElementById('product-card');
  return !el || el.hidden;
}, null, { timeout: 4000 }).catch(() => {});
const inside = (rect, p) => p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom;

// Stand where the camera looks at both products, so real taps can reach them.
await moveTo([cx, cy]);
await page.waitForFunction(() => window.__testShopLoadedInstanceCount() >= 2, null, { timeout: 30000 });
await page.waitForTimeout(800);
const view = await page.evaluate(() => window.__testShopCameraView());
const heading = Math.hypot(view.dx, view.dy) || 1;
let aPoint = null;
let bPoint = null;
for (const back of [2.5, 3.5, 1.5, 4.5, 0.5]) {
  await moveTo([cx - (view.dx / heading) * back, cy - (view.dy / heading) * back]);
  await page.waitForTimeout(800);
  aPoint = await screenPoint(FOR_SALE_ID);
  bPoint = await screenPoint(SOLD_OUT_ID);
  // Both fully on screen. The camera looks steeply down, so two products 1.6 m apart are far
  // apart on a phone: the neighbour sits near the right edge, which is a case worth having.
  const centred = (p) => p && p.inFront && Math.abs(p.ndcX) < 0.93 && Math.abs(p.ndcY) < 0.8;
  console.log(`framing back=${back}: A ${JSON.stringify(aPoint)} B ${JSON.stringify(bPoint)} view ${JSON.stringify(view)}`);
  if (centred(aPoint) && centred(bPoint)) break;
  aPoint = null;
}
check(aPoint !== null, 'both products can be put on screen');
if (!aPoint) await finish(browser, { pass: false, label: '#3651: product card (could not frame the products)', errors });

// The old product preview modal is gone.
check(await page.locator('#shop-product-preview-modal').count() === 0, 'the old product preview modal is not in the page');
check(!(await cardOpen()), 'no card is open before a tap');


// A real tap on the product that has photos.
await page.mouse.click(aPoint.x, aPoint.y);
await page.waitForFunction(() => document.getElementById('product-card').dataset.state === 'open', null, { timeout: 8000 });
check(await page.locator('#product-card-photos').isHidden(), 'no photos are shown before More is opened');
// #5258: the card itself shows the description cut to two lines; the whole of it and the detail rows are behind More.
const cardDescription = await page.evaluate(() => {
  const el = document.getElementById('product-card-description');
  return { text: el.textContent, clipped: el.scrollHeight > el.clientHeight + 1, lineHeight: parseFloat(getComputedStyle(el).lineHeight) || 0, height: el.clientHeight };
});
check(cardDescription.text === DESCRIPTION, 'the card carries the seller\'s description');
check(cardDescription.clipped, 'the card cuts a long description (the rest is behind More)');
check(await page.locator('#product-card-details').isHidden(), 'the whole description and the detail rows are behind More');
await page.click('#product-card-more-btn');
await page.waitForSelector('#product-card-details:not([hidden])', { timeout: 8000 });
check((await page.textContent('#product-card-description-full')) === DESCRIPTION, 'More shows the whole description');
const specTexts = await page.locator('#product-card-specs').evaluate((el) => [...el.children].map((c) => c.textContent));
check(JSON.stringify(specTexts) === JSON.stringify(['Material', 'oak', 'Voltage', '120 V']), `More lists the seller's own detail rows (${JSON.stringify(specTexts)})`);
await page.waitForSelector('#product-card-photos:not([hidden])', { timeout: 8000 });
check((await page.textContent('#product-card-photos-label')).trim() === 'Photos from the seller', 'the block says whose photos these are');
check(await page.locator('#product-card-photos-list .product-card-photo').count() === 2, 'both photos are listed');

// One tap opens a photo large, the close button sits in the upper right, and the card is not covered by it while closed.
await page.locator('#product-card-photos-list .product-card-photo').first().click();
await page.waitForSelector('#product-photo-viewer:not([hidden])', { timeout: 5000 });
const viewerSrc = await page.getAttribute('#product-photo-viewer-img', 'src');
check(/^\/uploads\/photos\/[0-9a-f]{64}\.png$/.test(viewerSrc), `the large photo is the stored one (${viewerSrc})`);
const closeBox = await page.locator('#product-photo-viewer-close').boundingBox();
check(closeBox && closeBox.x + closeBox.width > VIEWPORT.width - 70 && closeBox.y < 70, 'its close button is in the upper right');
await page.keyboard.press('Escape');
await page.waitForSelector('#product-photo-viewer', { state: 'hidden', timeout: 3000 });
check(await cardOpen(), 'Escape closed the photo and left the card open');
await page.locator('#product-card-photos-list .product-card-photo').first().click();
await page.click('#product-photo-viewer-close');
await page.waitForSelector('#product-photo-viewer', { state: 'hidden', timeout: 3000 });

// The neighbour has no photos: its card shows no photo block.
await page.keyboard.press('Escape');
await waitFolded();
await page.mouse.click(bPoint.x, bPoint.y);
await page.waitForFunction(() => document.getElementById('product-card').dataset.state === 'open' && document.getElementById('product-card-name').textContent.trim() === 'Card Crate Plain', null, { timeout: 8000 });
await page.click('#product-card-more-btn');
await page.waitForTimeout(800);
check(await page.locator('#product-card-photos').isHidden(), 'a product with no photos shows no photo block');
check(await page.locator('#product-card-details').isHidden(), 'a product with no description and no rows shows no details block (#5258)');
check((await page.textContent('#product-card-description')) === '', 'and no description line on the card (#5258)');

// #5258: a description the face shows whole is not said again under More (the live Brick's one sentence showed twice, one
// under the other). The detail rows are still there.
await page.keyboard.press('Escape');
await waitFolded();
const shortOpened = await page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, SHORT_ID);
await page.waitForFunction(() => document.getElementById('product-card').dataset.state === 'open' && document.getElementById('product-card-name').textContent.trim() === 'Card Crate Short', null, { timeout: 8000 }).catch(() => {});
const shortFace = await page.evaluate(() => {
  const el = document.getElementById('product-card-description');
  return { text: el.textContent, clipped: el.scrollHeight > el.clientHeight + 1 };
});
check(shortOpened && shortFace.text === SHORT_DESCRIPTION && !shortFace.clipped, `the card's face shows a short description whole (${JSON.stringify(shortFace)})`);
await page.click('#product-card-more-btn');
await page.waitForSelector('#product-card-details:not([hidden])', { timeout: 8000 }).catch(() => {});
check(await page.locator('#product-card-description-full').isHidden(), 'More does not say the same sentence again');
const shortSpecs = await page.locator('#product-card-specs').evaluate((el) => [...el.children].map((c) => c.textContent));
check(JSON.stringify(shortSpecs) === JSON.stringify(['Material', 'pine']) && await page.locator('#product-card-specs').isVisible(), `More still lists its detail row (${JSON.stringify(shortSpecs)})`);
check((await page.textContent('#product-card-description')) === SHORT_DESCRIPTION && await page.locator('#product-card-description').isVisible(), 'and the face keeps the sentence while More is open');

await finish(browser, { pass, label: "A product's card shows the seller's own photos behind More, large on a tap (#5286), and the seller's description and detail rows (#5258)", errors });
