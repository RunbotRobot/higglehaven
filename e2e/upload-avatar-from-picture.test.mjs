// #5758 slice 3: Add a product, "Make an avatar from one picture". One front picture starts the model, the finished model is given a
// skeleton (the avatar job), the real stages show, and the next step opens with Avatar already chosen. Both providers are answered
// here and never reached. 390x800.
import fs from 'node:fs';
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'Avatar Picture Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 800 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.route('**/api/builders/me', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  if (body.builder) { body.builder.videoGenerationAvailable = true; body.builder.videoGenerationCredits = 5; }
  await route.fulfill({ response, json: body });
});
const glb = fs.readFileSync(new URL('./fixtures/test-rigged-avatar.glb', import.meta.url));
let modelFields = null;
let avatarBody = null;
let avatarPolls = 0;
const now = new Date().toISOString();
await page.route('**/api/video-generation-jobs', async (route) => {
  if (route.request().method() !== 'POST') { await route.continue(); return; }
  const body = route.request().postDataBuffer()?.toString('latin1') || '';
  modelFields = ['front', 'left', 'back', 'right'].filter((f) => body.includes(`name="${f}"`));
  await route.fulfill({ status: 201, json: { jobId: 'model-job-1', status: 'processing' } });
});
await page.route('**/api/video-generation-jobs/model-job-1', (route) => route.fulfill({ json: { jobId: 'model-job-1', status: 'complete', modelUrl: '/fake/model.glb', createdAt: now } }));
await page.route('**/api/avatar-generation-jobs', async (route) => {
  avatarBody = route.request().postDataJSON();
  await route.fulfill({ status: 201, json: { jobId: 'avatar-job-1', status: 'processing', stage: 'rigging', modelUrl: null, createdAt: now, created: true } });
});
await page.route('**/api/avatar-generation-jobs/avatar-job-1', (route) => {
  avatarPolls += 1;
  const done = avatarPolls >= 3;
  route.fulfill({ json: { jobId: 'avatar-job-1', status: done ? 'complete' : 'processing', stage: done ? 'storing' : 'clips', modelUrl: done ? '/fake/avatar.glb' : null, createdAt: now, orientation: done ? { rotationX: 0, rotationY: 0, rotationZ: -Math.PI / 2 } : null } }); // #5867: the rig faces sideways: the server hands over the turn that stands it up
});
await page.route('**/fake/avatar.glb', (route) => route.fulfill({ body: glb, contentType: 'model/gltf-binary' }));
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.click('#upload-mode-video-btn');
await page.waitForSelector('#upload-avatar-picture-input', { state: 'attached', timeout: 15000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const png = Buffer.from(await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 80; c.height = 120;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#6a9'; ctx.fillRect(0, 0, 80, 120);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}), 'base64');
// #5865: before the avatar way is chosen the digital-good box says what it is for; choosing a picture for an avatar takes the box (and any
// answer already given) away, so no digital-good line is ever kept for an avatar.
check(await page.isVisible('#upload-digital-good-label'), 'the digital-good box is offered before the avatar way is chosen');
check(/not one of these/.test(await page.textContent('#upload-digital-good-label')), 'the box says an avatar is not one of its three things');
await page.check('#upload-digital-good-checkbox');
await page.selectOption('#upload-digital-good-disclaimer-select', 'art-file');
await page.setInputFiles('#upload-avatar-picture-input', { name: 'person.png', mimeType: 'image/png', buffer: png });
check(!(await page.isVisible('#upload-digital-good-label')) && !(await page.isVisible('#upload-digital-good-disclaimer-label')), 'choosing an avatar picture takes the digital-good box and its list away');
check(!(await page.isChecked('#upload-digital-good-checkbox')) && (await page.inputValue('#upload-digital-good-disclaimer-select')) === '', 'and nothing is kept from them');
const said = await page.textContent('#upload-avatar-picture-chosen');
check(/3 of your generations/.test(said), `the cost is said before starting (${said})`);
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-step-dimensions:not([hidden])', { timeout: 60000 });
check(modelFields && modelFields.length === 1 && modelFields[0] === 'front', `one front picture was sent (${JSON.stringify(modelFields)})`);
check(avatarBody?.modelJobId === 'model-job-1', `the avatar job started on the finished model (${JSON.stringify(avatarBody)})`);
await page.waitForSelector('#upload-kind-details[open]', { timeout: 10000 }).catch(() => {});
check(await page.evaluate(() => document.getElementById('upload-avatar-category-checkbox').checked), 'Avatar is already chosen on the next step');
// #5867: the size offered is a person's height (about 1.7 m, 5 ft 7 in), whatever size the engine's model came out at.
const offeredHeight = await page.inputValue('.upload-dimension-input[data-axis="z"]');
console.log('height offered:', offeredHeight);
check(/^(1\.[67]\d*|5\D+[67])/.test(offeredHeight.trim()), `the height offered is a person's (${offeredHeight})`);
// #5867: the turn the server read from the rig is already on the preview and in what the product will be saved with, without the seller touching Turn.
const turned = await page.evaluate(() => window.__testUploadOrientation());
check(turned.orientation && Math.abs(turned.orientation.rotationZ + Math.PI / 2) < 1e-9 && turned.orientation.rotationX === 0, `the front is stored as a quarter turn about the vertical (${JSON.stringify(turned.orientation)})`);
check(turned.previewTurnY !== null && Math.abs(turned.previewTurnY + Math.PI / 2) < 1e-9, `and the preview shows it (${turned.previewTurnY})`);
await finish(browser, { pass, label: '#5758: an avatar from one picture', errors: errors.filter((e) => !/Failed to load resource/.test(e)) });
