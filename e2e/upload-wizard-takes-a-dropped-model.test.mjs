// #4828 (found by the #4814 desktop walk): a model file dragged onto the page made the browser open the file and leave
// the app. A file dropped on the wizard's model step is taken like one chosen; a wrong type says so; a drop with the
// wizard closed is ignored (the page does not navigate).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crate = fs.readFileSync(path.join(REPO_ROOT, 'public', 'models', 'crate.glb')).toString('base64');
const LABEL = 'Drop Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

// Dispatches a real drop event carrying one file onto the page body; returns whether the page left it alone
// (defaultPrevented true means the browser will not navigate to the file).
const drop = (name, type, base64) => page.evaluate(({ name, type, base64 }) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File([bytes], name, { type }));
  const event = new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}, { name, type, base64 });

const url = page.url();
const closedPrevented = await drop('crate.glb', 'model/gltf-binary', crate);
await page.waitForTimeout(200);
console.log('drop with the wizard closed is ignored, not navigated (true, same url):', closedPrevented, page.url() === url);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
// Where making a model from a video is switched on the wizard opens on that; a drop must work from there too.
if (await page.locator('#upload-mode-file-btn').isVisible()) { /* left in video mode on purpose */ }

const wrongPrevented = await drop('notes.txt', 'text/plain', Buffer.from('hello').toString('base64'));
const wrongStatus = (await page.locator('#upload-status').textContent()).trim();
const wrongChosen = await page.evaluate(() => document.getElementById('upload-file-input').files.length);
console.log('a .txt is refused with a message and not chosen:', wrongPrevented, JSON.stringify(wrongStatus), wrongChosen);

const startedInVideoMode = await page.locator('#upload-video-section').isVisible();
const okPrevented = await drop('crate.glb', 'model/gltf-binary', crate);
const chosen = await page.evaluate(() => document.getElementById('upload-file-input').files[0]?.name ?? null);
console.log('a .glb dropped on the wizard is chosen:', okPrevented, chosen);
const fieldShown = await page.locator('#upload-file-field-row').isVisible();
console.log('started in video mode:', startedInVideoMode, '; the file field is shown after the drop (true):', fieldShown);

await page.fill('#upload-name', 'Dropped Crate');
await page.fill('#upload-price', '5');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 60000 });

const pass = closedPrevented && page.url() === url
  && wrongPrevented && wrongStatus.includes('.glb and .fbx') && wrongChosen === 0
  && okPrevented && chosen === 'crate.glb' && fieldShown && errors.length === 0;
await finish(browser, { pass, label: '#4828: a dropped model file is taken by the wizard, anywhere else it is ignored', errors });
