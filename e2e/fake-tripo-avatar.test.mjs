// #5758 slice 4: an avatar from one picture, walked through the real local Worker at phone size with the model provider faked.
//
// e2e/upload-avatar-from-picture.test.mjs answers our own API in the page, so it holds the screen and nothing behind it. Here nothing of
// ours is answered for: the page talks to the real Worker, and only the Worker's own requests to the provider are answered, by the
// stateful stand-in of scripts/fake-tripo-lib.mjs inside the faked local world (scripts/local-fake-stripe.mjs). So the whole path runs:
// the picture uploaded to the provider, the model task, the model downloaded and stored, the rig check, the skeleton, the clips, the
// file held to the checks an avatar gets and stored, the credits taken and returned, and the wizard's next step with Avatar chosen.
//
//   1. The figure cannot be given a skeleton (the rig check says no): the wizard says so in our words, and all three credits come back.
//   2. The same picture again: the avatar steps start over from the model already made (the provider is not asked for a second model,
//      its dearest step, #5855), the skeleton step is fed the model's task and the clips step the skeleton's, and the avatar is stored.
//
// No provider key exists here and none is needed: TRIPO_API_KEY below is made-up text the fake never checks, set for this file's own
// server process only. The server refuses every outbound request but the ones it fakes, and no generation credit of anyone's is spent.
import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { goToMode, openAddProductLeaf } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const shotDir = process.env.WALK_SHOT_DIR || null; // stills for a person to read, when asked for
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function answers(url) { try { return (await fetch(url)).ok; } catch { return false; } }
async function waitUntil(test, what, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) { if (await test()) return; await sleep(500); }
  throw new Error(`${what} did not happen within ${timeoutMs} ms`);
}

// 1. A seller, made on the plain server e2e/run-all.mjs started (no card key is set there, so the card step is granted), and their
// builder profile read once so that it exists.
const NAME = 'avatarwalker';
const signup = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${NAME}@e2e.test`, password: 'e2e-test-password-123', username: NAME, ageAttested: true }) });
const cookie = signup.headers.get('set-cookie')?.match(/hh_session=([^;]+)/)?.[0] || '';
const cleared = await fetch(`${base}/api/auth/confirm-card`, { method: 'POST', headers: { cookie } });
const mine = async () => (await (await fetch(`${base}/api/builders/me`, { headers: { cookie } })).json()).builder;
const builderId = (await mine())?.builderId;
check(signup.ok && cleared.ok && Boolean(builderId), `a seller is made and past the card step (${signup.status}, ${cleared.status})`);

// 2. That server is stopped and the seller is given five generation credits (in the world they come from credit orbs). Local database
// only, and with no server holding it open.
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/basket-config`)), 'the plain server stopping', 20000);
await sleep(1000);
execSync(`npx wrangler d1 execute higglehaven-db --local --json --command "UPDATE builders SET video_generation_credits = 5 WHERE builder_id = '${builderId}'"`, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });

// 3. The same world again with the provider faked.
const WALK_VARS = JSON.stringify({ TRIPO_API_KEY: 'tripo_local_fake_not_a_key', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret' });
const server = spawn('node', ['scripts/local-fake-stripe.mjs'], { cwd: root, env: { ...process.env, WALK_PORT: port, WALK_CONTROL_PORT: controlPort, WALK_VARS }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });
let browser = null;
async function end(code) {
  if (browser) await browser.close().catch(() => {});
  await fetch(`${control}/stop`, { method: 'POST' }).catch(() => {});
  await sleep(500);
  try { server.kill('SIGKILL'); } catch { /* already gone */ }
  if (code) console.log(`--- the faked world's own output (tail) ---\n${serverLog.slice(-6000)}\n--- end ---`);
  process.exit(code);
}
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-tripo-avatar (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-tripo-avatar (${err?.stack || err})`); await end(1); });
await waitUntil(async () => (await answers(`${control}/tripo/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);

const provider = async () => (await fetch(`${control}/tripo/state`)).json();
const posts = (state) => state.calls.filter((call) => call.method === 'POST').map((call) => call.path);
const count = (list, what) => list.filter((entry) => entry === what).length;
check((await mine()).videoGenerationCredits === 5 && (await mine()).videoGenerationAvailable === true, 'the seller holds five credits and making a model is offered');

// 4. The page, at phone size, signed in as that seller, in Sell with Add a product open on "make it from pictures".
browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
await context.addCookies([{ name: 'hh_session', value: cookie.replace(/^hh_session=/, ''), url: base }]);
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text()); });
const shot = async (name) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`), scale: 'css' }); };
await page.goto(base);
await goToMode(page, 'sell');
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.click('#upload-mode-video-btn');
await page.waitForSelector('#upload-avatar-picture-input', { state: 'attached', timeout: 15000 });
const png = Buffer.from(await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 80; c.height = 120;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#6a9'; ctx.fillRect(0, 0, 80, 120);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}), 'base64');

// 5. First try: the rig check says this figure cannot be given a skeleton.
await fetch(`${control}/tripo/next`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ for: 'rig-check', riggable: false }) });
await page.setInputFiles('#upload-avatar-picture-input', { name: 'person.png', mimeType: 'image/png', buffer: png });
check(/3 of your generations/.test(await page.textContent('#upload-avatar-picture-chosen')), 'the cost, three generations, is said before anything starts');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => document.getElementById('upload-status')?.classList.contains('error'), null, { timeout: 90000 });
const refusal = (await page.textContent('#upload-status')).trim();
console.log('what the wizard says:', refusal);
await shot('1-no-skeleton');
check(!(await page.isVisible('#upload-generation-wait')), 'the time the wait had reached is gone once the wait has ended');
check(/couldn't give this figure a skeleton/.test(refusal) && /arms a little away/.test(refusal) && /credit has been returned/.test(refusal), 'the wizard says, in our words, that the figure could not be given a skeleton and what helps');
let state = await provider();
check(JSON.stringify(posts(state)) === JSON.stringify(['files', 'generation/image-to-model', 'animations/rig-check']), `the provider was asked for a model and the free check, and for no skeleton (${posts(state).join(', ')})`);
check((await mine()).videoGenerationCredits === 5, `all three credits came back (${(await mine()).videoGenerationCredits} of 5)`);

// 6. The same picture again: the avatar steps start over from the model already made.
await page.click('#upload-submit-btn');
await page.waitForFunction(() => /skeleton|stand and walk|avatar/i.test(document.getElementById('upload-status')?.textContent || '') || !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 }).catch(() => {});
await shot('2-making');
await page.waitForSelector('#upload-step-dimensions:not([hidden])', { timeout: 120000 });
await shot('3-next-step');
state = await provider();
const asked = posts(state);
check(count(asked, 'files') === 1 && count(asked, 'generation/image-to-model') === 1, `the provider was not asked for a second model (${asked.join(', ')})`);
check(count(asked, 'animations/rig-check') === 2 && count(asked, 'animations/rig') === 1 && count(asked, 'animations/retarget') === 1, 'the second try ran the check, the skeleton and the clips once each');
const tasks = Object.values(state.tasks);
const modelTask = tasks.find((task) => task.type === 'image-to-model');
const rigTask = tasks.find((task) => task.type === 'rig');
const clipsTask = tasks.find((task) => task.type === 'retarget');
check(rigTask?.input === modelTask?.task_id, 'the skeleton step was fed the model\'s task');
check(clipsTask?.input === rigTask?.task_id && JSON.stringify(clipsTask?.animations) === JSON.stringify(['preset:idle', 'preset:walk']), 'the clips step was fed the skeleton\'s task and asked for idle and walk');
check(await page.evaluate(() => document.getElementById('upload-avatar-category-checkbox').checked), 'Avatar is already chosen on the next step');
check(!(await page.isVisible('#upload-generation-wait')), 'and no leftover time stands on the next step');
const offeredHeight = (await page.inputValue('.upload-dimension-input[data-axis="z"]')).trim();
check(/^(1\.[67]\d*|5\D+[67])/.test(offeredHeight), `the height offered is a person's (${offeredHeight})`);
check((await mine()).videoGenerationCredits === 2, `the avatar cost three credits (${(await mine()).videoGenerationCredits} of 5 left)`);

// 7. What was stored is the avatar file itself, served from our own storage, and nothing left this machine.
const jobs = await page.evaluate(async () => {
  const entries = performance.getEntriesByType('resource').map((entry) => entry.name);
  const jobUrl = entries.filter((name) => /\/api\/avatar-generation-jobs\/[^/]+$/.test(name)).pop();
  return jobUrl ? (await fetch(jobUrl)).json() : null;
});
check(jobs?.status === 'complete' && /^\/uploads\/models\/[0-9a-f]{64}\.glb$/.test(jobs?.modelUrl || ''), `the avatar job is complete and its file is in our storage (${JSON.stringify({ status: jobs?.status, modelUrl: jobs?.modelUrl })})`);
if (jobs?.modelUrl) {
  const stored = Buffer.from(await (await fetch(`${base}${jobs.modelUrl}`, { headers: { cookie } })).arrayBuffer());
  const fixture = fs.readFileSync(path.join(root, 'e2e/fixtures/test-rigged-avatar.glb'));
  check(stored.equals(fixture), `the stored file is the avatar the provider's last step returned (${stored.length} bytes)`);
}
const world = await (await fetch(`${control}/state`)).json();
console.log('outbound requests the faked world refused (none reach the network):', JSON.stringify(world.refusedOutbound.map((r) => `${r.method} ${r.url}`)));
check(!world.refusedOutbound.some((r) => /tripo/.test(r.url)), 'no request to the provider fell through to the refusal list');
const errors = pageErrors.filter((text) => !/Failed to load resource/.test(text));
console.log('page errors:', errors.length ? errors : 'none');
check(errors.length === 0, 'the page logged no errors');

console.log(failures.length ? `FAIL: fake-tripo-avatar (${failures.length} failed)` : 'PASS: fake-tripo-avatar');
await end(failures.length ? 1 : 0);
