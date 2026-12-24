// #5655: when the start-up sign-in check cannot be made (every /api route answers 500 once D1's daily allowance is used up, or the
// connection is gone), the door says so in one plain sentence with Try again and does not offer Sign up; a 200 { user: null } is
// still the ordinary door. Try again asks again, and once the check can be made the ordinary door shows.
import { chromium } from 'playwright';
import { finish } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));

let meMode = 'fail500';
await page.route('**/api/auth/me', async (route) => {
  if (meMode === 'fail500') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Internal error' }) });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: null }) });
});

await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#auth-unreachable:not([hidden])', { timeout: 30000 });
const read = () => page.evaluate(() => {
  const visible = (el) => !!el && !el.hidden && el.offsetParent !== null;
  return {
    title: document.getElementById('auth-modal-title').textContent,
    panel: visible(document.getElementById('auth-unreachable')),
    signupForm: visible(document.getElementById('auth-signup-form')),
    loginForm: visible(document.getElementById('auth-login-form')),
    tabs: visible(document.getElementById('auth-tabs')),
    text: document.getElementById('auth-unreachable-text').textContent,
    status: document.getElementById('auth-status').textContent,
  };
});
const failed = await read();
const failedOk = failed.panel && !failed.signupForm && !failed.loginForm && !failed.tabs && /couldn't reach higglehaven/.test(failed.text) && /Can't reach/.test(failed.title);

// Try again while it is still failing: says so, stays.
await page.click('#auth-unreachable-retry-btn');
await page.waitForFunction(() => /Still can't reach/.test(document.getElementById('auth-status').textContent), null, { timeout: 15000 });
const stillFailing = await read();
const stillOk = stillFailing.panel && !stillFailing.signupForm;

// The check can be made now and nobody is signed in: the ordinary door.
meMode = 'signedOut';
await page.click('#auth-unreachable-retry-btn');
await page.waitForFunction(() => document.getElementById('auth-unreachable').hidden, null, { timeout: 15000 });
const after = await read();
const afterOk = !after.panel && after.loginForm;

console.log({ failedOk, stillOk, afterOk, failed, after });
await finish(browser, { pass: failedOk && stillOk && afterOk, label: '#5655: the door says it could not check, with Try again, instead of offering Sign up', errors: errors.filter((e) => !/500/.test(String(e))) });
