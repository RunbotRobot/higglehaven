// #5413: views that look alike are a warning, never a block. A video of one plain colour (every frame the same) used to leave "Make my
// model from these views" disabled behind "look the same"; now the sentence names the views and what to do, the views that look alike are
// marked, and the seller can go on. The video is recorded in the page from a canvas. The provider is never reached. 390x800.
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'Alike Views Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 800 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.route('**/api/builders/me', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  if (body.builder) { body.builder.videoGenerationAvailable = true; body.builder.videoGenerationCredits = 3; }
  await route.fulfill({ response, json: body });
});
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', 'Plain Product');
await page.fill('#upload-price', '0');
await page.click('#upload-mode-video-btn');
await page.waitForSelector('#upload-video-input', { state: 'attached', timeout: 15000 });

// A 1.6 second video of one flat colour, recorded from a canvas in the page.
const base64 = await page.evaluate(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 160; canvas.height = 120;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(10);
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start();
  const started = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      ctx.fillStyle = '#f2f2f2';
      ctx.fillRect(0, 0, 160, 120);
      if (performance.now() - started < 1700) requestAnimationFrame(tick); else resolve();
    };
    tick();
  });
  recorder.stop();
  await done;
  const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
});
await page.setInputFiles('#upload-video-input', { name: 'plain.webm', mimeType: 'video/webm', buffer: Buffer.from(base64, 'base64') });
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-video-views-note', { timeout: 60000 });
await page.waitForFunction(() => /look alike/.test(document.getElementById('upload-video-views-note')?.textContent || ''), null, { timeout: 30000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const info = await page.evaluate(() => ({
  note: document.getElementById('upload-video-views-note').textContent,
  isError: document.getElementById('upload-video-views-note').classList.contains('error'),
  disabled: document.getElementById('upload-video-views-use').disabled,
  marked: document.querySelectorAll('.upload-video-view-alike').length,
  photosNoteHidden: document.getElementById('upload-photos-from-video-note').hidden, // #5415: said only once the views were added as photos
}));
console.log(JSON.stringify(info));
check(/All four views look alike\. If you went all the way round, carry on/.test(info.note), `the sentence names the case and says to carry on (${info.note})`);
check(!info.isError, 'it is a warning, not an error');
check(info.disabled === false, 'Make my model stays available');
check(info.photosNoteHidden === true, 'the photos line waits until the views have been added as photos');
check(info.marked === 4, `the views that look alike are marked (${info.marked})`);

await finish(browser, { pass: pass && errors.length === 0, label: '#5413: views that look alike warn and never block', errors });
