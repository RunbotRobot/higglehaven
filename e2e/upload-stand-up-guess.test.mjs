// #5027 leaf 6: ticking Avatar on a model that lies down stands it up on the wizard preview (stored as the product's orientation, 3pi/2);
// unticking takes the guess back; and once the seller has used Turn the guess never overrides them. An ordinary product is never guessed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LYING_MODEL_PATH = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-lying-avatar.glb');
const LABEL = 'Stand Up Guess Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

async function addProduct(name, steps) {
  await openAddProductLeaf(page);
  await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
  await page.fill('#upload-name', name);
  await page.fill('#upload-price', '5');
  await page.setInputFiles('#upload-file-input', LYING_MODEL_PATH);
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
  await page.waitForTimeout(300);
  for (const step of steps) {
    if (step === 'avatar') await page.locator('#upload-avatar-category-checkbox').click();
    if (step === 'turn') await page.click('#upload-turn-btn');
    await page.waitForTimeout(150);
  }
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
  await page.waitForTimeout(500);
}

await addProduct('Lying Plain', []);
await addProduct('Lying Avatar', ['avatar']);
await addProduct('Lying Unticked', ['avatar', 'avatar']);
await addProduct('Lying Turned First', ['turn', 'avatar']);
const { templates } = await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json());
const rotationOf = (name) => templates.find((t) => t.name === name)?.metadata?.orientation?.rotationX;
console.log('an ordinary product is never guessed (should be undefined):', rotationOf('Lying Plain'));
console.log('a lying avatar is stood up (should be 4.7124):', rotationOf('Lying Avatar'));
console.log('unticking takes the guess back (should be undefined):', rotationOf('Lying Unticked'));
console.log('the seller turning first wins over the guess (should be 1.5708):', rotationOf('Lying Turned First'));

const near = (value, expected) => Math.abs((value ?? Number.NaN) - expected) < 1e-6;
const pass = rotationOf('Lying Plain') === undefined && near(rotationOf('Lying Avatar'), (Math.PI * 3) / 2)
  && rotationOf('Lying Unticked') === undefined && near(rotationOf('Lying Turned First'), Math.PI / 2)
  && errors.filter((e) => !e.includes('Failed to load resource')).length === 0;
await finish(browser, { pass, label: '#5027 leaf 6: a lying avatar is offered stood up, and the seller always has the last word', errors });
