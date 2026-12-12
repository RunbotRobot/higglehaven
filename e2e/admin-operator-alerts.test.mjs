// #5320: the admin dashboard's controls for the emails sent when a real person arrives: the two switches above the Users table, and
// "Leave out of arrival emails" on an account's detail. The routes are covered by worker/operator-alert-settings.test.js; this is the
// real page: the box shows for a full admin, a switch survives a reload, and the account button flips its words and its setting.
import { ensureAdminSession, finish } from './helpers.mjs';
import { chromium } from 'playwright';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const adminCookie = await ensureAdminSession();
const [, adminToken] = adminCookie.split('=');
const stamp = Date.now();
const username = `alertperson${stamp}`;
const signedUp = await fetch(`${BASE_URL}/api/auth/signup`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: `e2e-alerts-${stamp}@example.com`, password: 'a fine long password', username, ageAttested: true }),
});
if (signedUp.status !== 201) throw new Error(`sign-up of the fixture failed (${signedUp.status})`);

const page = await browser.newPage();
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: adminToken, url: BASE_URL }]);
await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="accounts"]');
await page.waitForSelector('#operatorAlertsBox:not([hidden])', { timeout: 15000 });

const arrival = page.locator('#operatorAlertsArrival');
check(await arrival.isChecked(), 'the arrival switch starts on');
await arrival.uncheck();
await page.waitForFunction(() => !document.getElementById('operatorAlertsArrival').disabled);
await page.reload({ waitUntil: 'networkidle' });
await page.click('button[data-panel="accounts"]');
await page.waitForSelector('#operatorAlertsBox:not([hidden])', { timeout: 15000 });
check(!(await page.locator('#operatorAlertsArrival').isChecked()), 'the arrival switch stays off after a reload');
check(await page.locator('#operatorAlertsNewAccount').isChecked(), 'the new-account switch is untouched');
await page.locator('#operatorAlertsArrival').check();
await page.waitForFunction(() => !document.getElementById('operatorAlertsArrival').disabled);

await page.waitForSelector('.users-open', { timeout: 15000 });
await page.locator('.users-open', { hasText: username }).first().click();
await page.waitForSelector('.operator-alerts-btn', { timeout: 15000 });
check((await page.textContent('.operator-alerts-btn')).trim() === 'Leave out of arrival emails', 'the account button offers to leave it out');
await page.click('.operator-alerts-btn');
await page.waitForFunction(() => /Include in arrival emails/.test(document.querySelector('.operator-alerts-btn')?.textContent || ''), null, { timeout: 8000 });
await page.click('.operator-alerts-btn');
await page.waitForFunction(() => /Leave out of arrival emails/.test(document.querySelector('.operator-alerts-btn')?.textContent || ''), null, { timeout: 8000 });

await finish(browser, { pass: pass && errors.filter((e) => !/status of (401|404)/.test(e)).length === 0, label: '#5320: the admin dashboard switches and the leave-out button work', errors });
