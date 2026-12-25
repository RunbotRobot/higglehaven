// #5286 slice 5: Build's card of a selected placed product shows the seller's own photos behind its More, the same block Shop's
// product card shows. A product with photos shows "Photos from the seller" with its pictures; one without shows no block.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Build Card Photos Tester';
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
// #5258: the first product also carries its seller's description and detail rows.
const forSaleTemplate = await createTemplate({ name: 'Card Crate', priceCents: 0, metadata: { description: 'A sturdy crate.\nMade to order.', specs: [{ label: 'Material', value: 'pine' }] } });
const soldOutTemplate = await createTemplate({ name: 'Card Crate Plain', priceCents: 0 });

// #5286: the first product has two of its seller's photos, added through the real route; the second has none.
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_1X1_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
for (const imageDataUrl of [PNG_1X1, PNG_1X1_B]) {
  const added = await fetch(`${BASE_URL}/api/catalog/${forSaleTemplate}/photos`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `hh_session=${(await page.context().cookies()).find((c) => c.name === 'hh_session').value}` }, body: JSON.stringify({ imageDataUrl }) });
  if (added.status !== 201) throw new Error(`adding a photo failed (${added.status})`);
}


// Back to Build: pick the product with photos from the catalog and place it.
await page.reload();
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: false });
await page.waitForTimeout(800);
async function placeAndSelect(name, x, y) {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.locator('#catalog-picker-grid button').filter({ hasText: name }).first().click();
  await page.waitForTimeout(300);
  await page.mouse.click(x, y);
  await page.waitForTimeout(900);
}
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

await placeAndSelect('Card Crate', 160, 380);
await page.waitForSelector('#item-card:not([hidden])', { timeout: 8000 });
check(await page.locator('#item-card-photos').isHidden(), 'no photos are shown before More is opened');
if (await page.locator('#item-card-more').isHidden()) await page.click('#item-card-more-btn');
await page.waitForSelector('#item-card-photos:not([hidden])', { timeout: 8000 });
check((await page.locator('#item-card-photos .item-card-block-title').textContent()).trim() === 'Photos from the seller', 'the block says whose photos these are');
// #5258: the same More shows what the seller wrote about it.
check(await page.locator('#item-card-details').isVisible(), "More shows the seller's description and detail rows (#5258)");
check((await page.textContent('#item-card-description-full')) === 'A sturdy crate.\nMade to order.', 'the whole description is there (#5258)');
check(JSON.stringify(await page.locator('#item-card-specs').evaluate((el) => [...el.children].map((c) => c.textContent))) === JSON.stringify(['Material', 'pine']), 'and the detail rows (#5258)');
check(await page.locator('#item-card-photos-list .product-card-photo').count() === 2, 'both photos are listed');
await page.locator('#item-card-photos-list .product-card-photo').first().click();
await page.waitForSelector('#product-photo-viewer:not([hidden])', { timeout: 5000 });
check(/^\/uploads\/photos\/[0-9a-f]{64}\.png$/.test(await page.getAttribute('#product-photo-viewer-img', 'src')), 'the large photo is the stored one');
await page.click('#product-photo-viewer-close');
await page.waitForSelector('#product-photo-viewer', { state: 'hidden', timeout: 3000 });

// A built-in product (scenery, no seller) shows none.
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await placeAndSelect('Tree', 260, 420);
await page.waitForSelector('#item-card:not([hidden])', { timeout: 8000 });
if (await page.locator('#item-card-more').isHidden()) await page.click('#item-card-more-btn');
await page.waitForTimeout(800);
check(await page.locator('#item-card-photos').isHidden(), 'a product with no seller and no photos shows no block');
check(await page.locator('#item-card-details').isHidden(), 'and no description block (#5258)');

await finish(browser, { pass, label: "Build's card of a placed product shows the seller's own photos behind More (#5286)", errors });
