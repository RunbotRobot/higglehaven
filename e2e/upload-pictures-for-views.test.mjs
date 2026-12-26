// #5677: a model can be made from four or more photographs, not only from a video. They lead to the same check of the four views; a side
// with no picture says so and stops the step; once all four have one, the request that starts generation carries four stills. The
// provider is never reached (the job route is answered here). 390x800.
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'Pictures Views Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 800 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.route('**/api/builders/me', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  if (body.builder) { body.builder.videoGenerationAvailable = true; body.builder.videoGenerationCredits = 3; }
  await route.fulfill({ response, json: body });
});
let jobFields = null;
await page.route('**/api/video-generation-jobs', async (route) => {
  if (route.request().method() !== 'POST') { await route.continue(); return; }
  const body = route.request().postDataBuffer()?.toString('latin1') || '';
  jobFields = ['front', 'left', 'back', 'right'].filter((f) => body.includes(`name="${f}"`));
  await route.fulfill({ status: 503, json: { error: 'The model service is not available right now.', code: 'service_unavailable' } });
});
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', 'Picture Product');
await page.fill('#upload-price', '0');
await page.click('#upload-mode-video-btn');
await page.waitForSelector('#upload-pictures-input', { state: 'attached', timeout: 15000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const png = async (hue) => Buffer.from(await page.evaluate(async (h) => {
  const c = document.createElement('canvas'); c.width = 80; c.height = 60;
  const ctx = c.getContext('2d');
  ctx.fillStyle = `hsl(${h},70%,50%)`; ctx.fillRect(0, 0, 80, 60);
  ctx.fillStyle = '#fff'; ctx.fillRect(h % 50, 10, 20, 20);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}, hue), 'base64');
const file = async (i) => ({ name: `p${i}.png`, mimeType: 'image/png', buffer: await png(i * 70) });

// Three pictures: the limit is said and nothing is chosen.
await page.setInputFiles('#upload-pictures-input', [await file(0), await file(1), await file(2)]);
const tooFew = await page.textContent('#upload-pictures-chosen');
check(/at least 4/.test(tooFew), `three pictures are refused with the limit (${tooFew})`);

await page.setInputFiles('#upload-pictures-input', [await file(0), await file(1), await file(2), await file(3), await file(4)]);
check(/5 pictures ready/.test(await page.textContent('#upload-pictures-chosen')), 'five pictures are accepted');
// #5677: once pictures are chosen the step stops talking about a video lap.
const wording = await page.evaluate(() => ({ title: document.getElementById('upload-video-title').textContent, intro: document.getElementById('upload-video-intro').textContent }));
check(/from pictures/.test(wording.title) && !/steady lap/.test(wording.intro) && /front/.test(wording.intro), `the step reads as pictures (${wording.title})`);
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-video-views-note', { timeout: 30000 });
const selects = await page.$$('#upload-video-views select');
check(selects.length === 5, `one menu per picture, in the order added (${selects.length})`);

// An empty side stops the step and names the side.
await selects[2].selectOption(''); // picture 3 held the back
const empty = await page.evaluate(() => ({ note: document.getElementById('upload-video-views-note').textContent, off: document.getElementById('upload-video-views-use').disabled }));
check(/Choose a picture for the Back view/.test(empty.note) && empty.off, `an empty side names itself and blocks (${empty.note})`);
await selects[4].selectOption('2'); // picture 5 becomes the back
check(await page.evaluate(() => !document.getElementById('upload-video-views-use').disabled), 'giving the side to another picture lets the seller go on');
// Choosing a view another picture holds swaps the two and says so.
await selects[0].selectOption('2');
const swapped = await page.evaluate(() => ({ note: document.getElementById('upload-video-views-note').textContent, vals: [...document.querySelectorAll('#upload-video-views select')].map((x) => x.value) }));
check(swapped.vals.join() === '2,1,,3,0' && /Picture 1 is now the Back view/.test(swapped.note), `a held view swaps and says so (${swapped.vals} / ${swapped.note})`);
check(swapped.vals.filter((v) => v === '2').length === 1, 'no view is held twice');

await page.click('#upload-video-views-use');
await page.waitForFunction(() => true);
for (let i = 0; i < 40 && !jobFields; i++) await page.waitForTimeout(250);
check(jobFields && jobFields.length === 4, `the request carries four stills (${JSON.stringify(jobFields)})`);

await finish(browser, { pass, label: '#5677: pictures lead to the four views check', errors: errors.filter((e) => !/503|Failed to load resource/.test(e)) });
