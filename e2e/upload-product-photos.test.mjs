// #5286: photos chosen in the add-product step are kept with the new product; one can be removed first.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Upload Photos Tester';
const PRODUCT = 'Photographed Crate';
// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT);
await page.fill('#upload-price', '0');
await page.setInputFiles('#upload-file-input', CRATE);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 60000 });
await page.setInputFiles('#upload-photos-input', [
  { name: 'a.png', mimeType: 'image/png', buffer: PNG },
  { name: 'b.png', mimeType: 'image/png', buffer: PNG },
  { name: 'c.png', mimeType: 'image/png', buffer: PNG },
]);
const shown = await page.locator('#upload-photos-list .seller-photo').count();
await page.locator('#upload-photos-list .seller-photo button').first().click();
const afterRemove = await page.locator('#upload-photos-list .seller-photo').count();
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(800);
// The photos are sent after the wizard closes, so wait for them.
await page.waitForFunction(async (name) => {
  const { templates } = await (await fetch('/api/catalog?limit=100')).json();
  const t = templates.find((x) => x.name === name);
  if (!t) return false;
  const { photos } = await (await fetch(`/api/catalog/${t.templateId}/photos`)).json();
  return photos.length >= 2;
}, PRODUCT, { timeout: 15000 });
const kept = await page.evaluate(async (name) => {
  const { templates } = await (await fetch('/api/catalog?limit=100')).json();
  const t = templates.find((x) => x.name === name);
  const { photos } = await (await fetch(`/api/catalog/${t.templateId}/photos`)).json();
  return photos.length;
}, PRODUCT);
console.log('three chosen, one removed, two kept (should be 3 2 2):', shown, afterRemove, kept);
await finish(browser, { pass: shown === 3 && afterRemove === 2 && kept === 2 && errors.length === 0, label: '#5286: photos chosen while adding a product are kept with it', errors });
