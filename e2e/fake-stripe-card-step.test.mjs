// #5646 (part of #5290): a stranger's sign-up and the card step of the adult check, walked on a local world with Stripe faked, at
// phone size, through the real page. The live site's card step takes a real card, which no session may use, and a fleet account
// skips it, so nothing else walks what a new person meets first. This file holds what that walk found:
//
//   1. The sign-up form says the username rule on the field, and a refusal is read under the button, above the About link.
//   2. Closing the sign-in window leaves the note and a "Sign in" button under it, which opens the window again (it was a dead end).
//   3. A card the provider refuses, then a debit card, each say why in our words, and the world stays closed.
//   4. A credit card typed after the debit one is accepted. Before the fix the page confirmed the second card on the set-up the
//      first had used up, which Stripe refuses (as this faked world does), so a person whose first try was a debit card could not
//      get in without a reload. Stripe's own answer is asked and printed by e2e/verify-card-refusal-real-stripe.test.mjs.
//   5. The same card on a second account is refused in plain words, and another card then gets that person in too.
//   6. "Log out instead" on the step leaves the same note and button.
//
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the server refuses
// every outbound request but the ones it fakes. It also keeps the fake's card pieces (a funding type, a fingerprint, a refusal at
// the card step, a set-up that takes one card) from rotting. Usernames with spaces are taken by a server on this machine on
// purpose (worker/lib/username-rules.js), so that refusal is held by the unit suite, not here.
import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { STRIPE_JS_STUB, stripeJsAnswers, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const PASSWORD = 'card-step-walk-password-123';
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function answers(url) { try { return (await fetch(url)).ok; } catch { return false; } }
async function waitUntil(test, what, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) { if (await test()) return; await sleep(500); }
  throw new Error(`${what} did not happen within ${timeoutMs} ms`);
}

// The plain server e2e/run-all.mjs started is stopped, and the same database is served again with Stripe faked.
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/basket-config`)), 'the plain server stopping', 20000);
await sleep(1000);
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  PAYMENT_CHOICE_ENABLED: 'false', SALES_TAX_ENABLED: 'false', TAB_PURCHASES_ENABLED: 'false', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
});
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
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-card-step (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-card-step (${err?.stack || err})`); await end(1); });

await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
const nextCard = (card) => fetch(`${control}/next-card`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(card) });

browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const pageErrors = [];
// A person who has never been here, on a phone, with Stripe.js stubbed and answered from the fake.
async function arrive(who) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(`${who}: pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(`${who}: ${msg.text()}`); });
  const plan = { asked: [], webhooks: [], cardIntents: [] };
  await page.exposeFunction('__walkStripe', stripeJsAnswers({ plan, control, base }));
  await page.addInitScript(STRIPE_JS_STUB);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#auth-modal.visible', { timeout: 60000 });
  return { context, page, plan };
}
const worldRead = (page) => page.evaluate(async () => (await fetch('/api/landlets?limit=1', { credentials: 'include' })).status);
const verifyStatus = (page) => page.evaluate(() => document.getElementById('verify-status')?.textContent.trim() ?? '');
async function signUp(page, name) {
  await page.click('.auth-tab-btn[data-auth-view="signup"]');
  await page.fill('#auth-signup-username', name);
  await page.fill('#auth-signup-email', `${name.toLowerCase()}@e2e.test`);
  await page.fill('#auth-signup-password', PASSWORD);
  await page.check('#auth-signup-age-attest');
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/auth/signup'), { timeout: 60000 }),
    page.click('#auth-signup-form button[type="submit"]'),
  ]);
  return response.status();
}
async function atCardStep(page) {
  await page.waitForSelector('#verify-modal.visible', { timeout: 20000 });
  await page.waitForSelector('#verify-card-step:not([hidden])', { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('verify-continue-btn').disabled, null, { timeout: 30000 });
}
// Presses "Verify card" and waits for the answer: the step closes, or it says something and can be pressed again.
async function tryCard(page, card) {
  if (card) await nextCard(card);
  await page.click('#verify-continue-btn');
  await page.waitForFunction(() => !document.getElementById('verify-modal').classList.contains('visible')
    || (!document.getElementById('verify-continue-btn').disabled && document.getElementById('verify-status').textContent.trim() !== '' && document.getElementById('verify-status').textContent.trim() !== 'Verifying…'), null, { timeout: 30000 });
  const closed = (await page.locator('#verify-modal.visible').count()) === 0;
  return { closed, said: closed ? '' : await verifyStatus(page) };
}

// 1 and 2. The first screen.
const first = await arrive('first');
await first.page.click('.auth-tab-btn[data-auth-view="signup"]');
const usernameLabel = await first.page.evaluate(() => document.querySelector('#auth-signup-form label')?.childNodes[0]?.textContent.trim());
check(usernameLabel === 'Username (letters and numbers only)', `the username rule is said on the field ("${usernameLabel}")`);
check((await first.page.locator('#shop-access-door').count()) === 0, 'no "Sign in" button stands behind the open sign-in window');
await first.page.click('#auth-close-btn');
await first.page.waitForSelector('#shop-access-door', { timeout: 15000 });
const closedState = await first.page.evaluate(() => {
  const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
  return { note: document.getElementById('shop-status').textContent, noteBox: box('shop-status'), door: document.getElementById('shop-access-door').textContent, doorBox: box('shop-access-door') };
});
console.log('after closing the sign-in window:', JSON.stringify(closedState));
check(closedState.note === 'Sign in and complete age verification to continue.' && closedState.door === 'Sign in', 'the note and a "Sign in" button are left');
check(closedState.doorBox.top >= closedState.noteBox.bottom && closedState.doorBox.height >= 44, 'the button sits under the note and is big enough for a thumb');
await first.page.click('#shop-access-door');
await first.page.waitForSelector('#auth-modal.visible', { timeout: 30000 });
check((await first.page.locator('#shop-access-door:visible').count()) === 0, 'the button opens the sign-in window again, and goes');

// 3 and 4. A new person: a refused card, a debit card, then a credit card.
const madeFirst = await signUp(first.page, 'CardStepOne');
check(madeFirst === 201, `a new person signs up (${madeFirst})`);
await atCardStep(first.page);
check((await worldRead(first.page)) === 403, 'the world is closed while the step is open');
const declined = await tryCard(first.page, { declinedAtSetup: 'card_declined' });
console.log('a card the provider refuses:', JSON.stringify(declined));
check(!declined.closed && /^The card was declined\./.test(declined.said) && /Nothing was charged/.test(declined.said), 'a card the provider refuses says so in our words, and that nothing was charged');
const debit = await tryCard(first.page, { funding: 'debit' });
console.log('a debit card:', JSON.stringify(debit));
check(!debit.closed && /^That is a debit card\./.test(debit.said), 'a debit card says it is a debit card and why that is not proof');
check((await worldRead(first.page)) === 403, 'the world is still closed after the two refusals');
const credit = await tryCard(first.page, { fingerprint: 'fp_card_step_same' });
console.log('a credit card after the debit one:', JSON.stringify(credit), '| what the page asked the card provider:', JSON.stringify(first.plan.asked.map((a) => a.id.slice(-8))));
check(credit.closed, 'a credit card typed after the debit one is accepted (a fresh set-up was fetched for it)');
const setups = [...new Set(first.plan.asked.filter((a) => a.op === 'confirmSetup').map((a) => a.id))];
check(setups.length === 2, `the refused card and the debit card shared one set-up and the credit card had its own (${setups.length} set-ups)`);
await first.page.waitForFunction(async () => (await fetch('/api/landlets?limit=1', { credentials: 'include' })).status === 200, null, { timeout: 20000 });
check((await worldRead(first.page)) === 200, 'the world is open to them now');
await first.context.close();

// 5. A second person with the same card, then another card.
const second = await arrive('second');
const madeSecond = await signUp(second.page, 'CardStepTwo');
check(madeSecond === 201, `a second person signs up (${madeSecond})`);
await atCardStep(second.page);
const taken = await tryCard(second.page, { fingerprint: 'fp_card_step_same' });
console.log('the same card on a second account:', JSON.stringify(taken));
check(!taken.closed && /^This card has already been used to verify a different account\./.test(taken.said), 'the same card on a second account is refused in plain words');
const other = await tryCard(second.page);
check(other.closed, 'another card then gets that person in');

// 1 again: a refusal from the server is read under the button, above the About link.
const third = await arrive('third');
await third.page.click('.auth-tab-btn[data-auth-view="signup"]');
await third.page.fill('#auth-signup-username', 'CardStepThree');
await third.page.fill('#auth-signup-email', 'cardstepone@e2e.test'); // the first person's address
await third.page.fill('#auth-signup-password', PASSWORD);
await third.page.check('#auth-signup-age-attest');
await third.page.click('#auth-signup-form button[type="submit"]');
await third.page.waitForFunction(() => document.getElementById('auth-status').textContent.trim() !== '', null, { timeout: 20000 });
const refusal = await third.page.evaluate(() => {
  const top = (el) => el.getBoundingClientRect().top;
  return { said: document.getElementById('auth-status').textContent.trim(), statusTop: top(document.getElementById('auth-status')), aboutTop: top(document.getElementById('auth-about-link')), buttonBottom: document.querySelector('#auth-signup-form button[type="submit"]').getBoundingClientRect().bottom, aboutShown: document.getElementById('auth-about-link').offsetParent !== null };
});
console.log('an address already used:', JSON.stringify(refusal));
check(refusal.said === 'Email is already registered' && refusal.statusTop >= refusal.buttonBottom && refusal.statusTop < refusal.aboutTop && refusal.aboutShown, 'the refusal is read under the Sign up button, above the About link');
// The About link belongs to the signed-out forms: when they are hidden (the account view of the same window), it is hidden too.
const aboutWithAccountView = await third.page.evaluate(() => {
  const forms = document.getElementById('auth-logged-out');
  forms.hidden = true;
  const display = getComputedStyle(document.getElementById('auth-about-link')).display;
  forms.hidden = false;
  return display;
});
check(aboutWithAccountView === 'none', `the About link goes when the signed-out forms do (${aboutWithAccountView})`);

// 6. "Log out instead" on the step.
await third.page.fill('#auth-signup-email', 'cardstepthree@e2e.test');
const [madeThird] = await Promise.all([
  third.page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/auth/signup'), { timeout: 60000 }),
  third.page.click('#auth-signup-form button[type="submit"]'),
]);
check(madeThird.status() === 201, `a third person signs up (${madeThird.status()})`);
await atCardStep(third.page);
await third.page.click('#verify-logout-btn');
await third.page.waitForSelector('#shop-access-door', { timeout: 15000 });
check((await third.page.locator('#verify-modal.visible').count()) === 0 && (await worldRead(third.page)) === 401, '"Log out instead" signs them out, with the world closed');
check((await third.page.locator('#shop-access-door:visible').count()) === 1, 'and the "Sign in" button is there for the way back');

// Nothing left this machine, and the page logged only the refusals it was shown.
const state = await (await fetch(`${control}/state`)).json();
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500), `the fake answered every Stripe call (${state.calls.length} calls)`);
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');
const errors = pageErrors.filter((text) => !/Failed to load resource: the server responded with a status of 40[0139]/.test(text));
console.log('page errors:', errors.length ? errors : 'none');
check(errors.length === 0, 'the page logged no errors');

console.log(failures.length ? `FAIL: fake-stripe-card-step (${failures.length} failed)` : 'PASS: fake-stripe-card-step');
await end(failures.length ? 1 : 0);
