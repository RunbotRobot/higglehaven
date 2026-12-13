// #1620 (sub-issue of #1616): the "Generate from video" entry point
// alongside the existing Upload Model flow. TRIPO_API_KEY is never
// configured in local dev/e2e (same convention as every other
// third-party-API integration in this codebase, see worker/index.js's
// tripoConfigured), so a real generation can't be exercised end-to-end
// here -- this test instead covers everything reachable without one: the
// mode toggle, picking a real video file and extracting frames from it in
// the browser (src/main.js's extractVideoFrames, exercised for real
// against e2e/fixtures/test-object-video.webm), submitting the job, and
// getting a clear error with the "back to manual upload" fallback once
// the (unconfigured) backend 503s -- rather than the modal silently
// freezing or looking broken, which is the issue's own explicit ask.
//
// e2e/fixtures/test-object-video.webm is a generated fixture: a 2-second,
// 320x240 VP8 webm (no real-world counterpart) recorded from an animated
// canvas via MediaRecorder, picked purely to be a real, decodable video
// file small enough to commit.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = path.join(REPO_ROOT, 'e2e', 'fixtures', 'test-object-video.webm');

const LABEL = 'Video Gen Entry Point Tester';
const PRODUCT_NAME = 'Suite Video-Generated Product';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page, 'video'); // #4078: the steps open on making a model from a video
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });

// #4076: with no provider connected (the e2e Worker never has TRIPO_API_KEY) nothing is offered to record: the
// video way is not drawn and one plain sentence says why, before anything could be recorded.
await page.waitForSelector('#upload-video-off-note:not([hidden])', { timeout: 15000 });
const offNoteText = (await page.textContent('#upload-video-off-note')).trim();
const recordHiddenWhenOff = !(await page.isVisible('#upload-video-record-btn')) && !(await page.isVisible('#upload-mode-video-btn'));
console.log('off: note says so (should be true):', offNoteText === "Turning a video into a model isn't available right now.");
console.log('off: no record/generate way offered (should be true):', recordHiddenWhenOff);

// The refusal can still arrive after a video was chosen (the provider went away in between). Make the profile
// say it is available again, reopen, and drive the rest of the flow against the real 503.
await page.route('**/api/builders/me', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  if (body.builder) body.builder.videoGenerationAvailable = true;
  await route.fulfill({ response, json: body });
});
await page.click('#upload-cancel-btn');
await openAddProductLeaf(page, 'video');
await page.waitForSelector('#upload-video-record-btn', { state: 'visible', timeout: 15000 });

// Before toggling: the video way is the one on screen, the file row is not.
const videoFirst = await page.isVisible('#upload-video-section') && !(await page.isVisible('#upload-file-field-row'));
const recordLabelInitially = (await page.textContent('#upload-video-record-btn')).trim();
console.log('video way shown first, file row hidden (should be true):', videoFirst);
console.log('video button reads Record, or Choose a video where there is no camera (should be true):', ['Record', 'Choose a video'].includes(recordLabelInitially), recordLabelInitially);

await page.fill('#upload-name', PRODUCT_NAME);
await page.fill('#upload-price', '5'); // #3252: price is checked on this step

// The quiet second way: a model file already in hand, and back again.
await page.click('#upload-mode-file-btn');
const fileRowAfterSwitch = await page.isVisible('#upload-file-field-row') && !(await page.isVisible('#upload-video-section'));
await page.click('#upload-mode-video-btn');
const fileRowVisibleInitially = videoFirst && fileRowAfterSwitch;
const videoSectionHiddenInitially = true;

const videoSectionVisibleAfterToggle = await page.evaluate(() => !document.getElementById('upload-video-section').hidden);
// #3585: the `hidden` attribute alone is not enough -- a `display:flex` author rule
// on .field-with-tooltip used to outrank it, leaving the model-file picker on screen
// beside the video picker. Check what a person can actually see.
const fileRowHiddenAfterToggle = await page.evaluate(() => document.getElementById('upload-file-field-row').hidden)
  && !(await page.isVisible('#upload-file-input')) && !(await page.isVisible('#upload-file-field-row'));
const videoPickerVisibleAfterToggle = await page.isVisible('#upload-video-record-btn');
const submitLabelInVideoMode = await page.textContent('#upload-submit-btn');
// #2442/#2521: a fresh builder starts with 0 video_generation_credits
// (migrations/0127's own default) -- refreshUploadVideoCredits runs as part
// of entering video mode, but it does a real fetchMyBuilder() network
// round-trip before populating this line, and setUploadFileMode fires it
// without awaiting it. Reading textContent synchronously right after the
// click raced that fetch under CI load and intermittently saw '' instead of
// the populated line (#2521) -- wait for it to actually populate first.
// #2639 (sub-issue of #2635): waitForFunction's signature is (pageFunction,
// arg, options) -- a bare (fn, { timeout }) call puts the options object in
// the `arg` slot instead, so `options` stayed undefined and the real applied
// timeout was always Playwright's actual default (30000ms), never the
// smaller number written here. The explicit `null` arg reaches the options
// slot, and the timeout itself is widened to 60000ms for real headroom under
// CI load.
await page.waitForFunction(
  () => document.getElementById('upload-video-credits').textContent.trim().length > 0,
  null,
  { timeout: 60000 },
);
const videoCreditsTextAfterToggle = (await page.textContent('#upload-video-credits')).trim();
console.log('video section visible after toggling (should be true):', videoSectionVisibleAfterToggle);
console.log('manual file row hidden after toggling (should be true):', fileRowHiddenAfterToggle);
console.log('submit button reads "Generate model" in video mode (should be true):', submitLabelInVideoMode.trim() === 'Generate model');
console.log('video-credits line after toggling into video mode (should say 0 remaining and what to do, #2442/#3585):', videoCreditsTextAfterToggle);

await page.setInputFiles('#upload-video-input', FIXTURE_PATH);
const recordedLabel = (await page.textContent('#upload-video-record-btn')).trim();
const chosenLine = (await page.textContent('#upload-video-chosen')).trim();
console.log('after choosing a video the button reads Record again / Choose another video and the line says it is ready (should be true):', ['Record again', 'Choose another video'].includes(recordedLabel), chosenLine);
// #5269 leaf 5: before anything is sent the seller sees the four views, labelled, with a slider each, and no credit is used.
let jobCreateRequests = 0;
page.on('request', (request) => { if (request.method() === 'POST' && /video-generation/.test(request.url())) jobCreateRequests += 1; });
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-video-views .upload-video-view', { timeout: 60000 });
const viewLabels = await page.locator('#upload-video-views .upload-video-view strong').allTextContents();
const viewSliders = await page.locator('#upload-video-views input[type="range"]').count();
console.log('four labelled views with a slider each (should be Front,Left,Back,Right and 4):', viewLabels.join(','), viewSliders);
if (viewLabels.join(',') !== 'Front,Left,Back,Right' || viewSliders !== 4) process.exitCode = 1;
console.log('nothing sent while the views are showing (should be 0):', jobCreateRequests);
if (jobCreateRequests !== 0) process.exitCode = 1;
// Going back sends nothing and leaves the form ready to generate again.
await page.click('#upload-video-views-back');
await page.waitForSelector('#upload-video-views', { state: 'detached', timeout: 5000 });
const reenabledAfterBack = await page.evaluate(() => !document.getElementById('upload-submit-btn').disabled);
console.log('going back re-enables Generate and sent nothing (should be true, 0):', reenabledAfterBack, jobCreateRequests);
if (!reenabledAfterBack || jobCreateRequests !== 0) process.exitCode = 1;
await page.click('#upload-submit-btn');
await page.waitForSelector('#upload-video-views-use:not([disabled])', { timeout: 60000 });
await page.click('#upload-video-views-use');

// The four views are drawn from the real fixture in the browser (real decode + canvas draw) before the job-create request ever fires; it runs
// before the job-create request ever fires -- generous timeout for that
// plus the request/response round trip.
// #2639 (sub-issue of #2635): same waitForFunction arg/options bug as above
// -- null arg, timeout widened to 60000ms.
const reachedTerminalStatus = await page
  .waitForFunction(
    () => {
      const status = document.getElementById('upload-status');
      return status && status.classList.contains('error') && status.textContent.trim().length > 0;
    },
    null,
    { timeout: 60000 },
  )
  .then(() => true)
  .catch(() => false);
const statusText = await page.textContent('#upload-status').catch(() => '');
console.log('reached an error status after submitting (should be true):', reachedTerminalStatus);
console.log('error status text (diagnostic only, expect something about video generation not being configured):', statusText);

// The whole point of this sub-issue's "On failure, a clear retry/fallback
// path" ask: the modal must not be left stuck disabled/looking broken --
// the submit button re-enables and the manual-upload toggle is still
// reachable.
const submitReenabled = await page.evaluate(() => !document.getElementById('upload-submit-btn').disabled);
console.log('submit button re-enabled after the failure (should be true):', submitReenabled);

await page.click('#upload-mode-file-btn');
const backToFileMode = await page.evaluate(() => {
  const fileFieldRow = document.getElementById('upload-file-field-row');
  const videoSection = document.getElementById('upload-video-section');
  return !fileFieldRow.hidden && videoSection.hidden;
});
console.log('"Back to manual file upload" restores the file-pick row (should be true):', backToFileMode);

// This test deliberately drives the (expected, handled) "provider not
// configured" failure path -- unlike every other e2e test in this suite,
// which only exercises happy paths and can assert errors.length === 0
// outright. The 503 resource-load log and the matching console.error
// (src/main.js's handleUploadVideoStep, same "report the real error"
// convention handleUploadFileStep's own outer catch already uses) are
// both expected here; anything else in `errors` would be a genuine,
// unexpected failure.
const unexpectedErrors = errors.filter(
  (message) => !message.includes('503') && !message.includes('Video-to-3D generation is not configured'),
);
console.log('unexpected page errors (should be empty):', unexpectedErrors);

const refusalMessageOk = statusText.includes("isn't available right now") && statusText.includes('was not used');
console.log('refusal after choosing a video says nothing was used (should be true):', refusalMessageOk);

const pass = offNoteText === "Turning a video into a model isn't available right now." && recordHiddenWhenOff && refusalMessageOk
  && fileRowVisibleInitially && videoSectionHiddenInitially && videoSectionVisibleAfterToggle
  && fileRowHiddenAfterToggle && submitLabelInVideoMode.trim() === 'Generate model'
  && videoPickerVisibleAfterToggle && ['Record again', 'Choose another video'].includes(recordedLabel) && chosenLine.startsWith('Video ready:')
  && ['Record', 'Choose a video'].includes(recordLabelInitially)
  && videoCreditsTextAfterToggle === '0 free model generations remaining. Collect a credit orb in the world to earn one.'
  && reachedTerminalStatus && submitReenabled && backToFileMode && unexpectedErrors.length === 0;
await finish(browser, {
  pass,
  label: 'The "Generate from video" entry point toggles correctly, extracts real frames from a picked video, and fails gracefully with a working manual-upload fallback when the provider is unconfigured (#1620)',
  errors: unexpectedErrors,
});
