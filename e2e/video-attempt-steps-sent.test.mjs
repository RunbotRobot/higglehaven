// #5398: the Add a product flow notes the steps of a model attempt that only the browser knows, by name, once each, to
// POST /api/video-attempt-events: video_chosen, views_shown, view_changed, sent (with the job id), and left_before_sending when
// the window closes before a job was sent (and not after one was). The provider and the job routes are stubbed. 390x800.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-object-video.webm');
const LABEL = 'Attempt Steps Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 800 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.route('**/api/builders/me', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  if (body.builder) { body.builder.videoGenerationAvailable = true; body.builder.videoGenerationCredits = 3; }
  await route.fulfill({ response, json: body });
});
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });

const posted = [];
page.on('request', (request) => {
  if (request.method() === 'POST' && request.url().endsWith('/api/video-attempt-events')) posted.push(JSON.parse(request.postData() || '{}'));
});
await page.route('**/api/video-generation-jobs', async (route) => {
  if (route.request().method() !== 'POST') return route.continue();
  await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ jobId: 'job-e2e-steps', status: 'processing' }) });
});
await page.route('**/api/video-generation-jobs/job-e2e-steps', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jobId: 'job-e2e-steps', createdAt: new Date().toISOString(), status: 'processing', stage: 'waiting' }) }));

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const stepsOf = () => posted.map((p) => p.step);

async function toViews() {
  await openAddProductLeaf(page);
  await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
  await page.fill('#upload-name', `Steps Target ${posted.length}`);
  await page.fill('#upload-price', '0');
  await page.click('#upload-mode-video-btn');
  await page.waitForSelector('#upload-video-input', { state: 'attached', timeout: 15000 });
  await page.setInputFiles('#upload-video-input', FIXTURE_PATH);
  await page.click('#upload-submit-btn');
  await page.waitForSelector('#upload-video-views-use:not([disabled])', { timeout: 60000 });
}

// Attempt 1: pick a video, see the views, move one, close the window before sending.
await toViews();
await page.locator('#upload-video-views input[type=range]').first().evaluate((el) => { el.value = '300'; el.dispatchEvent(new Event('input', { bubbles: true })); });
await page.click('#upload-cancel-btn');
await page.waitForTimeout(800);
check(JSON.stringify(stepsOf()) === JSON.stringify(['video_chosen', 'views_shown', 'view_changed', 'left_before_sending']), `attempt 1 notes its steps once each and the early leave (${stepsOf()})`);
const key1 = posted[0]?.attemptKey;
check(posted.every((p) => p.attemptKey === key1), 'attempt 1 is one key');

// Attempt 2: pick a video, see the views, send; closing afterwards is not an early leave.
posted.length = 0;
await toViews();
await page.click('#upload-video-views-use');
await page.waitForFunction(() => document.getElementById('upload-status').textContent.includes('Waiting in line'), null, { timeout: 20000 });
await page.waitForTimeout(500);
await page.click('#upload-cancel-btn');
await page.waitForTimeout(800);
check(JSON.stringify(stepsOf()) === JSON.stringify(['video_chosen', 'views_shown', 'sent']), `attempt 2 notes sent and no early leave (${stepsOf()})`);
check(posted.find((p) => p.step === 'sent')?.jobId === 'job-e2e-steps', 'sent carries the job id');
check(posted[0]?.attemptKey && posted[0].attemptKey !== key1, 'a second attempt has its own key');
check(posted.every((p) => !('video' in p) && Object.keys(p).every((k) => ['attemptKey', 'step', 'jobId'].includes(k))), 'only the key, the step name and the job id are sent');

await finish(browser, { pass: pass && errors.length === 0, label: '#5398: a model attempt notes its browser-only steps by name', errors });
