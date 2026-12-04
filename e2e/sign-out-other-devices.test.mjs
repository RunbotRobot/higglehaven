// #4830: "Sign out my other devices" in the Account panel ends every other session of the account and keeps this one,
// without changing the password. Two devices are two browser contexts signed in to one account. The wrong-password
// refusal is covered at the API level (worker/sign-out-other-devices.test.js): through the page a real 401 is logged by
// Chrome as an error, which this suite's no-errors check would count (same reasoning as change-password.test.mjs).
import { launchPage, finish, waitForText, clearVerifyModalIfShown, clickAccountEntry } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const NAME = 'Sign Out Others Suite';
const { browser, page, errors } = await launchPage({ promptAnswer: NAME });
const email = `sign-out-others-suite-${Date.now()}@example.com`;
const password = 'a fine long password';

async function openAuthModal(p) {
  if ((await p.locator('#auth-modal.visible').count()) > 0) return;
  await p.click('#account-menu-toggle');
  await p.waitForSelector('#account-menu-panel.expanded', { timeout: 5000 });
  await clickAccountEntry(p);
  await p.waitForSelector('#auth-modal.visible', { timeout: 5000 });
}

// --- Device 1 (the phone): sign up through the page ---
await openAuthModal(page);
await page.click('.auth-tab-btn[data-auth-view="signup"]');
await page.fill('#auth-signup-username', NAME);
await page.fill('#auth-signup-email', email);
await page.fill('#auth-signup-password', password);
await page.check('#auth-signup-age-attest');
await page.click('#auth-signup-form button[type="submit"]');
await waitForText(page, '#account-auth-btn', NAME);
await clearVerifyModalIfShown(page);

// --- Device 2 (the laptop): a separate context signed in to the same account ---
const laptop = await browser.newContext();
const login = await laptop.request.post(`${BASE_URL}/api/auth/login`, { data: { email, password } });
const meOnLaptop = async () => (await (await laptop.request.get(`${BASE_URL}/api/auth/me`)).json()).user;
console.log('the laptop signed in (should be 200):', login.status());
const laptopBefore = await meOnLaptop();
console.log('the laptop is signed in before (should be the account):', laptopBefore?.email);

// --- The trigger starts collapsed; Cancel changes nothing ---
await openAuthModal(page);
const triggerVisible = await page.locator('#auth-sign-out-others-btn').isVisible();
const formHidden = await page.locator('#auth-sign-out-others-form').isHidden();
console.log('trigger visible and form hidden before any click (should be true, true):', triggerVisible, formHidden);
await page.click('#auth-sign-out-others-btn');
await page.waitForSelector('#auth-sign-out-others-form:not([hidden])', { timeout: 5000 });
const hintText = await page.locator('#auth-sign-out-others-form .auth-hint').textContent();
console.log('the form says what it does (should say everywhere except this device):', hintText.trim());
await page.click('#auth-sign-out-others-cancel-btn');
await page.waitForSelector('#auth-sign-out-others-form[hidden]', { state: 'attached', timeout: 5000 });
const laptopAfterCancel = await meOnLaptop();
console.log('Cancel leaves the laptop signed in (should be the account):', laptopAfterCancel?.email);

// --- The real thing ---
await page.click('#auth-sign-out-others-btn');
await page.fill('#auth-sign-out-others-password', password);
await page.click('#auth-sign-out-others-form button[type="submit"]');
const status = await waitForText(page, '#auth-status', 'signed out of your other devices', { timeout: 8000 });
console.log('status after (should say the other devices are signed out, this one is not):', status);
const laptopAfter = await meOnLaptop();
console.log('the laptop is signed out (should be null):', laptopAfter);
const phoneStillIn = await page.locator('#account-auth-btn').textContent();
console.log('the phone is still signed in (should show the name):', phoneStillIn);
// The password is unchanged: the laptop can sign in again with it.
const relogin = await laptop.request.post(`${BASE_URL}/api/auth/login`, { data: { email, password } });
console.log('the same password still signs in (should be 200):', relogin.status());

const pass = login.status() === 200 &&
  laptopBefore?.email === email &&
  triggerVisible && formHidden &&
  /everywhere except this device/i.test(hintText) &&
  laptopAfterCancel?.email === email &&
  /signed out of your other devices/i.test(status) && /still signed in/i.test(status) &&
  laptopAfter === null &&
  phoneStillIn.includes(NAME) &&
  relogin.status() === 200 &&
  errors.length === 0;
await laptop.close();
await finish(browser, { pass, label: 'Sign out my other devices ends the laptop and keeps the phone (#4830)', errors });
