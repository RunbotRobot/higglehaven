// #5415 item 3: the avatar / animation ticks sit behind a closed
// "An avatar or an animation?" disclosure for a plain product, and the
// disclosure opens by itself for a model that carries motion clips.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAIN = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const CLIPS = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-rigged-avatar.glb');
const LABEL = 'Kind Details Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

async function toSizeStep(model, name) {
  await openAddProductLeaf(page);
  await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
  await page.fill('#upload-name', name);
  await page.fill('#upload-price', '5');
  await page.setInputFiles('#upload-file-input', model);
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
}
const isOpen = () => page.evaluate(() => document.getElementById('upload-kind-details').open);
const boxVisible = () => page.isVisible('#upload-avatar-category-checkbox');

let failed = false;
const check = (label, ok) => { console.log(`${ok ? 'ok' : 'FAIL'}: ${label}`); if (!ok) failed = true; };

await toSizeStep(PLAIN, 'Plain Crate');
await page.waitForTimeout(1500);
check('plain product: disclosure closed', (await isOpen()) === false);
check('plain product: avatar tick not on screen', (await boxVisible()) === false);
// A DOM click: budAware's locator handler would otherwise open it before a Playwright click lands.
await page.evaluate(() => document.getElementById('upload-kind-summary').click());
await page.waitForTimeout(300);
check('tapping the summary shows the ticks', (await boxVisible()) === true);
await page.click('#upload-cancel-btn').catch(() => {});
await page.evaluate(() => document.getElementById('upload-modal').classList.remove('visible'));

await page.reload();
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: false });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await toSizeStep(CLIPS, 'Moving Thing');
await page.waitForFunction(() => document.getElementById('upload-animations-detected').hidden === false, null, { timeout: 15000 });
check('model with motion: disclosure open by itself', (await isOpen()) === true);
check('model with motion: avatar tick on screen', (await boxVisible()) === true);

await finish(browser, { pass: !failed, label: 'upload-kind-details-closed', errors });
