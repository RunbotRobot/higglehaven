// #5278: My products > Edit size can set each side separately, like the upload step: "Set each side separately" (off by default, so
// the lockstep stays the normal way) lets the height be typed alone; Save size stretches the stored model to the sizes typed (the
// declared size equals what the file renders, and the file carries the stretch).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'EditSizeEachSide';
const PRODUCT = 'Edit Stretch Crate';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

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
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);

const row = () => page.locator('.seller-row').filter({ hasText: PRODUCT });
await row().locator('.seller-row-toggle').click();
await page.waitForTimeout(300);
await row().locator('.seller-size-toggle').click();
await page.waitForTimeout(300);
const input = (n) => row().locator('.seller-size-input').nth(n);
const value = async (n) => Number(await input(n).inputValue());
const start = { x: await value(0), y: await value(1), z: await value(2) };
console.log('sides (m):', JSON.stringify(start));

// #5803: nothing typed yet, so Save size is greyed; a change wakes it.
const saveSize = () => row().locator('button', { hasText: 'Save size' });
check((await saveSize().getAttribute('aria-disabled')) === 'true', 'Save size is greyed while the size is as saved');

// Locked: typing the width moves the others.
await input(0).fill(String((start.x * 2).toFixed(2)));
await input(0).dispatchEvent('input');
await page.waitForTimeout(200);
check(Math.abs((await value(1)) - start.y * 2) < 0.03, 'locked: the depth follows the width');
check((await saveSize().getAttribute('aria-disabled')) === null, 'Save size wakes once a side is changed');

// Unlocked: the height alone.
await row().locator('.seller-size-unlock-checkbox').check();
await input(2).fill(String((start.z * 0.5).toFixed(2)));
await input(2).dispatchEvent('input');
await page.waitForTimeout(200);
check(Math.abs((await value(0)) - start.x * 2) < 0.03 && Math.abs((await value(1)) - start.y * 2) < 0.03, 'unlocked: typing the height leaves width and depth alone');

await row().locator('button', { hasText: 'Save size' }).click();
await page.waitForFunction(() => Array.from(document.querySelectorAll('.seller-size-status')).some((el) => /Saved/.test(el.textContent)), null, { timeout: 60000 });
const stored = (await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json())).templates.find((t) => t.name === PRODUCT);
console.log('stored size:', JSON.stringify(stored?.dimensions));
check(Math.abs(stored.dimensions.width - start.x * 2) < 0.03 && Math.abs(stored.dimensions.depth - start.y * 2) < 0.03 && Math.abs(stored.dimensions.height - start.z * 0.5) < 0.03, 'the stored size is what was typed on each side');
const scales = await page.evaluate(async (url) => {
  const buf = await (await fetch(url)).arrayBuffer();
  const view = new DataView(buf);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, view.getUint32(12, true))));
  return (json.nodes || []).map((n) => n.scale || (n.matrix ? [n.matrix[0], n.matrix[5], n.matrix[10]] : null)).filter(Boolean);
}, stored.modelUrl);
console.log('node scales in the stored file:', JSON.stringify(scales));
check(scales.some((s) => Math.abs(s[0] - 2) < 0.05 && Math.abs(s[1] - 0.5) < 0.05 && Math.abs(s[2] - 2) < 0.05), 'the stored file carries the stretch (width x2, height x0.5, depth x2 in the file\'s own axes)');

await finish(browser, { pass: pass && errors.length === 0, label: '#5278: Edit size can set each side separately', errors });
