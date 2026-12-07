// #5027: the Add a product wizard has a Turn button on its dimensions step; a quarter turn is shown on the preview at once and is stored as
// the product's own `metadata.orientation` when the product is created (a product left unturned stores none).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Upload Turn Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

async function addProduct(name, turns) {
  await openAddProductLeaf(page);
  await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
  await page.fill('#upload-name', name);
  await page.fill('#upload-price', '5');
  await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
  await page.waitForTimeout(300);
  for (let i = 0; i < turns; i += 1) await page.click('#upload-turn-btn');
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
  await page.waitForTimeout(500);
}

await addProduct('Turned Crate', 1);
await addProduct('Straight Crate', 0);
await addProduct('Full Circle Crate', 4);
const { templates } = await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json());
const orientationOf = (name) => templates.find((t) => t.name === name)?.metadata?.orientation;
const turned = orientationOf('Turned Crate');
console.log('one tap stores a quarter turn (should be rotationX 1.5708):', JSON.stringify(turned));
console.log('no tap stores no orientation (should be undefined):', JSON.stringify(orientationOf('Straight Crate')));
console.log('four taps come back to upright and store none (should be undefined):', JSON.stringify(orientationOf('Full Circle Crate')));

const pass = Math.abs((turned?.rotationX ?? 0) - Math.PI / 2) < 1e-6
  && orientationOf('Straight Crate') === undefined && orientationOf('Full Circle Crate') === undefined
  && errors.filter((e) => !e.includes('Failed to load resource')).length === 0;
await finish(browser, { pass, label: '#5027: the Add a product wizard stores how the seller turned the product', errors });
