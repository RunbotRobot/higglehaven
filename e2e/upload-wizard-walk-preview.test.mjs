// #6073 (left from #5758): the wizard's preview of a model that carries idle and walk clips stands it, and a tap on the preview
// starts and stops the walk, through the world's own clip code. A drag (turning the preview) is not a tap. A model with no clips
// gets nothing. Phone-width viewport (launchPage's default). e2e/fixtures/test-rigged-avatar.glb carries clips named idle, walk and fly.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIPS_MODEL = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-rigged-avatar.glb');

const LABEL = 'Walk Preview Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', 'Walk Preview Avatar');
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CLIPS_MODEL);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForFunction(() => typeof window.__uploadWalkPreviewState === 'function', null, { timeout: 15000 });
const state = () => page.evaluate(() => window.__uploadWalkPreviewState());

const standing = await state();
console.log('the preview stands the avatar first (should be idle):', standing);

const box = await page.locator('.seller-preview-canvas').boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

await page.mouse.click(cx, cy);
const afterTap = await state();
console.log('after a tap (should be walk):', afterTap);

// A drag turns the preview and does not toggle the walk.
await page.mouse.move(cx, cy);
await page.mouse.down();
await page.mouse.move(cx + 60, cy + 10, { steps: 6 });
await page.mouse.up();
const afterDrag = await state();
console.log('after a drag (should still be walk):', afterDrag);

await page.mouse.click(cx, cy);
const afterSecondTap = await state();
console.log('after a second tap (should be idle):', afterSecondTap);

const pass = standing === 'idle' && afterTap === 'walk' && afterDrag === 'walk' && afterSecondTap === 'idle' && errors.length === 0;
await finish(browser, {
  pass,
  label: '#6073: the wizard preview of an avatar stands it and walks it on a tap, not on a drag',
  errors,
});
