// #5278: the size step normally keeps a model's shape (typing one side moves the other two). "Set each side separately" lets a seller
// type each side on its own, and the stored model is stretched to fit: the declared size equals what the file renders, and the file
// carries the stretch as one node scale (x width, y height, z depth in the file's own axes). Unticking brings the shape back.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'EachSideTester';
const PRODUCT = 'Stretched Crate';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
// #5719: the checkbox belongs to the Dimensions step; before a model is read there are no sides to set, so it is not shown.
check(!(await page.locator('#upload-dimensions-unlock').isVisible()), 'before a model is read the "Set each side separately" checkbox is not shown');
await page.fill('#upload-name', PRODUCT);
await page.fill('#upload-price', '0');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(500);

const box = (axis) => page.locator(`.upload-dimension-input[data-axis="${axis}"]`);
const value = async (axis) => Number(await box(axis).inputValue());
const start = { x: await value('x'), y: await value('y'), z: await value('z') };
console.log('measured sides (m):', JSON.stringify(start));

// Locked (the normal way): typing the width moves the other two in step.
await box('x').fill(String((start.x * 2).toFixed(2)));
await box('x').dispatchEvent('input');
await page.waitForTimeout(200);
const locked = { y: await value('y'), z: await value('z') };
check(Math.abs(locked.y - start.y * 2) < 0.03 && Math.abs(locked.z - start.z * 2) < 0.03, `locked: the other two sides follow the width (${JSON.stringify(locked)})`);

// #5786: only the box toggles it. A tap on the words or the empty space of the row, with a measurement field focused, leaves the
// field and leaves the checkbox as it was.
await box('x').focus();
const rowBox = await page.locator('#upload-dimensions-unlock-row').boundingBox();
const wordsBox = await page.locator('#upload-dimensions-unlock-text').boundingBox();
await page.mouse.click(wordsBox.x + wordsBox.width / 2, wordsBox.y + wordsBox.height / 2);
await page.mouse.click(rowBox.x + rowBox.width - 4, rowBox.y + rowBox.height / 2);
check(!(await page.locator('#upload-dimensions-unlock').isChecked()), 'a tap on the words or the empty space of the row does not toggle "Set each side separately"');
check(!(await page.evaluate(() => document.activeElement?.classList.contains('upload-dimension-input'))), 'the tap leaves the measurement field');
const unlockBox = await page.locator('#upload-dimensions-unlock').boundingBox();
const hitBox = await page.locator('#upload-dimensions-unlock-row .check-hit').boundingBox();
check(hitBox.width >= 44 && hitBox.height >= 44, `the box has a 44 px tap area (${Math.round(hitBox.width)}x${Math.round(hitBox.height)})`);
await page.mouse.click(unlockBox.x + unlockBox.width / 2, unlockBox.y + unlockBox.height / 2);
check(await page.locator('#upload-dimensions-unlock').isChecked(), 'a tap on the box toggles it');
await page.uncheck('#upload-dimensions-unlock');

// Unlocked: each side is typed on its own and the others stay put.
await page.check('#upload-dimensions-unlock');
await box('z').fill(String((start.z * 0.5).toFixed(2)));
await box('z').dispatchEvent('input');
await page.waitForTimeout(200);
const afterHeight = { x: await value('x'), y: await value('y'), z: await value('z') };
check(Math.abs(afterHeight.x - start.x * 2) < 0.03 && Math.abs(afterHeight.y - start.y * 2) < 0.03, `unlocked: typing the height leaves width and depth alone (${JSON.stringify(afterHeight)})`);
check(Math.abs(afterHeight.z - start.z * 0.5) < 0.03, `unlocked: the height is what was typed (${afterHeight.z})`);

// Unticking brings the shape back from the width.
await page.uncheck('#upload-dimensions-unlock');
await page.waitForTimeout(200);
const relocked = { x: await value('x'), y: await value('y'), z: await value('z') };
check(Math.abs(relocked.y - start.y * 2) < 0.03 && Math.abs(relocked.z - start.z * 2) < 0.03, `unticking restores the shape from the width (${JSON.stringify(relocked)})`);

// Unlock again, stretch, and create the product.
await page.check('#upload-dimensions-unlock');
await box('z').fill(String((start.z * 0.5).toFixed(2)));
await box('z').dispatchEvent('input');
await page.waitForTimeout(200);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 60000 });
await page.waitForTimeout(800);
const stored = (await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json())).templates.find((t) => t.name === PRODUCT);
console.log('stored size:', JSON.stringify(stored?.dimensions));
check(Math.abs(stored.dimensions.width - start.x * 2) < 0.03 && Math.abs(stored.dimensions.depth - start.y * 2) < 0.03 && Math.abs(stored.dimensions.height - start.z * 0.5) < 0.03, 'the stored size is what was typed on each side');

// The file carries the stretch: one node's scale is (width factor, height factor, depth factor) in the file's own axes.
const nodeScales = await page.evaluate(async (url) => {
  const buf = await (await fetch(url)).arrayBuffer();
  const view = new DataView(buf);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLength)));
  // the exporter writes a non-uniform node as a matrix (or a scale): read the diagonal either way
  return (json.nodes || []).map((n) => n.scale || (n.matrix ? [n.matrix[0], n.matrix[5], n.matrix[10]] : null)).filter(Boolean);
}, stored.modelUrl);
console.log('node scales in the stored file:', JSON.stringify(nodeScales));
check(nodeScales.some((s) => Math.abs(s[0] - 2) < 0.05 && Math.abs(s[1] - 0.5) < 0.05 && Math.abs(s[2] - 2) < 0.05), 'the stored file carries the stretch (width x2, height x0.5, depth x2 in the file\'s own axes)');

await finish(browser, { pass: pass && errors.length === 0, label: '#5278: Set each side separately stretches the model to the sizes typed', errors });
