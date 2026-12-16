// #5414: making a model from a video needs only the video. With the name, the price and the shipping amount all still empty, Generate model
// goes on to the views and then to a finished model (the provider and the job routes are stubbed), the size step opens, and only when
// Create product is pressed are the missing details asked for: the fields are shown on that step, each refusal names what is missing and
// focuses it, and once they are filled in the product is created. 390x800, the owner's shipping switch on.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-object-video.webm');
const LABEL = 'VideoFirstTester';
const PRODUCT = 'Video First Crate';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 800 } });
await page.route('**/api/shipping-config', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ costsEnabled: true }) }));
await page.route('**/api/builders/me', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  if (body.builder) { body.builder.videoGenerationAvailable = true; body.builder.videoGenerationCredits = 3; }
  await route.fulfill({ response, json: body });
});
await page.route('**/api/video-generation-jobs', async (route) => {
  if (route.request().method() !== 'POST') return route.continue();
  await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ jobId: 'job-e2e-first', status: 'processing' }) });
});
await page.route('**/api/video-generation-jobs/job-e2e-first', (route) => route.fulfill({
  status: 200, contentType: 'application/json',
  body: JSON.stringify({ jobId: 'job-e2e-first', createdAt: new Date().toISOString(), status: 'complete', modelUrl: '/models/crate.glb' }),
}));
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
// Nothing typed: no name, no price, no shipping amount.
await page.click('#upload-mode-video-btn');
await page.waitForSelector('#upload-video-input', { state: 'attached', timeout: 15000 });
await page.setInputFiles('#upload-video-input', FIXTURE_PATH);
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-video-views-use:not([disabled])', { timeout: 60000 });
const refusedFirst = ((await page.locator('#upload-status').textContent()) ?? '').trim();
check(!/Name is required|Say what shipping|Enter a price/.test(refusedFirst), `Generate model is not refused for the details (${refusedFirst})`);
await page.click('#upload-video-views-use');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 90000 });
await page.waitForTimeout(400);
check(await page.evaluate(() => !document.getElementById('upload-step-dimensions').contains(document.getElementById('upload-name'))), 'the details are not on the size step until they are needed');

// Create product with the name missing: asked for here, with the field shown on this step and focused.
await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
check(/Name is required/.test(((await page.locator('#upload-status').textContent()) ?? '')), 'the missing name is asked for at Create product');
check(await page.evaluate(() => document.getElementById('upload-step-dimensions').contains(document.getElementById('upload-name'))), 'the details are shown on the size step');
check(await page.evaluate(() => document.activeElement?.id === 'upload-name'), 'the name field has focus');
await page.fill('#upload-name', PRODUCT);

// Then the price, then the shipping amount, each asked for with its field in view.
await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
check(/price/i.test(((await page.locator('#upload-status').textContent()) ?? '')), 'the missing price is asked for next');
await page.fill('#upload-price', '5');
await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
const shippingRefusal = ((await page.locator('#upload-status').textContent()) ?? '').trim();
check(/Say what shipping costs to United States/.test(shippingRefusal), `the shipping amount is asked for last (${shippingRefusal})`);
check(await page.locator('.upload-shipping-cost').first().isVisible(), 'the shipping box is open and showing on the size step');
await page.locator('.upload-shipping-cost').first().fill('0');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);
const { templates } = await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json());
const stored = templates.find((t) => t.name === PRODUCT);
check(Boolean(stored), 'the product was created once the details were filled in');
check(JSON.stringify(stored?.metadata?.shippingZoneCosts) === '{"us":0}', `its shipping is stored as an explicit 0 (${JSON.stringify(stored?.metadata?.shippingZoneCosts)})`);

await finish(browser, { pass, label: '#5414: a model is made from a video before the name, price and shipping are typed; they are asked for at Create product', errors });
