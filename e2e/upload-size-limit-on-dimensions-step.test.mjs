// #4702 (found walking #4677): the Confirm dimensions step accepted any positive size (1e9 m wide). It now refuses a
// side outside 1 mm to 1,000 m on the step, naming the limit, before anything is rescaled or uploaded again.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Size Limit Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', 'Size Limit Crate');
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 60000 });
await page.waitForTimeout(400);

const width = page.locator('.upload-dimension-input').first();
const status = async () => (await page.locator('#upload-status').textContent()).trim();
await width.fill('1e9');
await page.click('#upload-submit-btn');
await page.waitForTimeout(400);
const tooBig = await status();
const stillOnStep = await page.locator('#upload-step-dimensions').isVisible();
console.log('a width of 1e9 (should name the 1,000 m limit):', tooBig);
console.log('and the person is still on the step (should be true):', stillOnStep);
await width.fill('0.0000001');
await page.click('#upload-submit-btn');
await page.waitForTimeout(400);
const tooSmall = await status();
console.log('a width of 0.0000001 (should name the 1 mm limit):', tooSmall);

const pass = tooBig.includes('at most 1,000 m') && stillOnStep && tooSmall.includes('at least 1 mm') && errors.length === 0;
await finish(browser, { pass, label: '#4702: the Confirm dimensions step refuses a size outside the product bounds, naming the limit', errors });
