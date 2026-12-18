// #5269 leaf 1: while a model is made from a video the seller sees how long it has been going (counted from the job's own start,
// so a job started a minute ago already reads 1:xx), the real stage in words, and a bar only when the provider reports a
// percentage, which never moves backward. The provider and the job routes are stubbed: TRIPO_API_KEY is never set in e2e.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-object-video.webm');
const LABEL = 'Generation Wait Tester';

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

const startedAt = new Date(Date.now() - 70_000).toISOString();
let statusCalls = 0;
const script = [
  { status: 'processing', stage: 'waiting' },
  { status: 'processing', stage: 'making', progress: 40 },
  { status: 'processing', stage: 'making', progress: 30 }, // lower than shown: the bar stays at 40
  { status: 'failed', error: 'The provider could not make this model. Your credit has been returned.' },
];
await page.route('**/api/video-generation-jobs', async (route) => {
  if (route.request().method() !== 'POST') return route.continue();
  await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ jobId: 'job-e2e-wait', status: 'processing' }) });
});
await page.route('**/api/video-generation-jobs/job-e2e-wait', async (route) => {
  const step = script[Math.min(statusCalls, script.length - 1)];
  statusCalls += 1;
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jobId: 'job-e2e-wait', createdAt: startedAt, ...step }) });
});

await page.fill('#upload-name', 'Wait Target');
await page.fill('#upload-price', '0');
await page.click('#upload-mode-video-btn');
await page.waitForSelector('#upload-video-input', { state: 'attached', timeout: 15000 });
await page.setInputFiles('#upload-video-input', FIXTURE_PATH);
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-video-views-use:not([disabled])', { timeout: 60000 });
await page.click('#upload-video-views-use');

const text = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.trim() ?? '', sel);
await page.waitForFunction(() => document.getElementById('upload-status').textContent.includes('Waiting in line'), null, { timeout: 15000 });
const elapsed = await text('#upload-generation-elapsed');
const elapsedFromJobStart = /^1:\d\d$/.test(elapsed);
const barHiddenWithoutProgress = await page.evaluate(() => document.getElementById('upload-generation-bar').hidden);

await page.waitForFunction(() => document.getElementById('upload-status').textContent.includes('Making your model'), null, { timeout: 15000 });
await page.waitForFunction(() => !document.getElementById('upload-generation-bar').hidden && document.getElementById('upload-generation-bar').value === 40, null, { timeout: 15000 });
await page.waitForTimeout(3500); // the next poll reports 30: the bar must not go back
const barAfterLower = await page.evaluate(() => document.getElementById('upload-generation-bar').value);

await page.waitForFunction(() => document.getElementById('upload-status').textContent.includes('Your credit has been returned'), null, { timeout: 20000 });
const waitGoneAfterFailure = await page.evaluate(() => document.getElementById('upload-generation-wait').hidden);

console.log('elapsed counts from the job start (1:xx):', elapsed, elapsedFromJobStart);
console.log('no bar without a provider percentage:', barHiddenWithoutProgress, '| bar stays at 40 after a lower report:', barAfterLower);
console.log('wait row gone after the failure:', waitGoneAfterFailure);
const pass = elapsedFromJobStart && barHiddenWithoutProgress && barAfterLower === 40 && waitGoneAfterFailure;
// The page keeps asking for /api/builders/me, and the handler above waits on route.fetch(): closing the browser while one
// is in flight threw after every check had passed (twice in a row in CI on 2026-12-18). The routes are let go first.
await page.unrouteAll({ behavior: 'ignoreErrors' });
await finish(browser, { pass, label: 'While a model generates the seller sees elapsed time, the real stage and a never-backward bar only when the provider reports progress (#5269)', errors });
