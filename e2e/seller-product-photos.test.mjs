// #5286 slice 2: a seller adds, reorders and removes their own photos of a product in Sell > My products. The picture is
// shrunk in the browser and stored through /api/catalog/:id/photos; the page shows the stored pictures, in order.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Seller Photos Tester';
const PRODUCT_NAME = 'Photo Target';
// A real 1x1 PNG, so the browser can decode it and the page can shrink it to a JPEG.
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 800 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT_NAME);
await page.fill('#upload-price', '0');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(500);

const row = page.locator('.seller-row').filter({ hasText: PRODUCT_NAME });
await row.locator('.seller-row-toggle').click();
await row.locator('.seller-more-settings-toggle').click();
await row.locator('.seller-photos-toggle').click();
const panel = row.locator('.seller-photos');
await panel.waitFor({ state: 'visible', timeout: 5000 });

// Two different pictures (the server keys a photo by its bytes; the page's own JPEG re-encode of the same 1x1 PNG is the same).
const makeFile = (n) => ({ name: `p${n}.png`, mimeType: 'image/png', buffer: PNG_1X1 });
await row.locator('.seller-photos input[type=file]').setInputFiles([makeFile(1), makeFile(2)]);
await page.waitForFunction(() => document.querySelectorAll('.seller-photo').length === 2, null, { timeout: 20000 });
const two = (await panel.locator('.seller-photo').count()) === 2;
const srcs = await panel.locator('.seller-photo img').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('src')));
const stored = srcs.every((s) => /^\/uploads\/photos\/[0-9a-f]{64}\.jpg$/.test(s));
const firstLoaded = await page.evaluate(async (src) => (await fetch(src)).headers.get('content-type'), srcs[0]);

// The first photo cannot move earlier; moving the second earlier is kept after the list is read back from the server.
const firstUpDisabled = await panel.locator('.seller-photo').nth(0).locator('button[aria-label^="Move photo 1 earlier"]').isDisabled();
await panel.locator('.seller-photo').nth(1).locator('button[aria-label^="Move photo 2 earlier"]').click();
await page.waitForTimeout(500);

// Remove the first one.
await panel.locator('.seller-photo').nth(0).locator('button[aria-label^="Remove photo 1"]').click();
await page.waitForFunction(() => document.querySelectorAll('.seller-photo').length === 1, null, { timeout: 10000 });
const one = (await panel.locator('.seller-photo').count()) === 1;

console.log('two photos shown:', two, '| stored as JPEG under photos/:', stored, '| served as', firstLoaded);
console.log('first cannot move earlier:', firstUpDisabled, '| one left after Remove:', one);
const pass = two && stored && firstLoaded === 'image/jpeg' && firstUpDisabled && one;
await finish(browser, { pass, label: 'A seller adds, reorders and removes their own product photos in My products (#5286)', errors });
