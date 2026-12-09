// #5164 B: the date-of-birth boxes of the seller payout form move on by themselves, typed with a real keyboard: 01 then 31 then 1988
// lands in the three boxes; a single 3 in the month moves on at once while a single 1 waits; Backspace in an empty day goes back to the
// month; a whole pasted date fills all three.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payout Dob Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });
await page.route('**/api/sellers/me/stripe-account*', async (route) => {
  if (route.request().method() !== 'GET') { await route.continue(); return; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: false, status: 'not_started', requirementsCurrentlyDue: [] }) });
});
await page.route('**/api/sellers/me/payouts', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null }) });
});
await openPayoutsLeaf(page);
await page.waitForFunction(() => /owed to you so far/.test(document.querySelector('#bud-leaf-payouts .payout-owed')?.textContent || ''), null, { timeout: 15000 });
await page.locator('#bud-leaf-payouts .payout-open').click();
await page.waitForSelector('#bud-leaf-payouts .payout-form', { state: 'visible', timeout: 5000 });

const leaf = page.locator('#bud-leaf-payouts');
const box = (label) => leaf.locator('label', { hasText: label }).locator('input').first();
const focusedLabel = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '');
const values = async () => [await box('Month').inputValue(), await box('Day').inputValue(), await box('Year').inputValue()];

await box('Month').click();
await page.keyboard.type('01');
const afterMonth = await focusedLabel();
await page.keyboard.type('31');
const afterDay = await focusedLabel();
await page.keyboard.type('1988');
const typed = await values();
console.log('typed 01, 31, 1988 with no taps between:', JSON.stringify({ afterMonth, afterDay, typed }));

// A single 3 in the month moves on at once; a single 1 waits for a second digit.
await box('Month').fill('');
await box('Month').click();
await page.keyboard.type('3');
const threeMovesOn = (await focusedLabel()) === 'Birth day';
await box('Month').fill('');
await box('Month').click();
await page.keyboard.type('1');
const oneWaits = (await focusedLabel()) === 'Birth month';

// Backspace in an empty day goes back to the month.
await box('Day').fill('');
await box('Day').click();
await page.keyboard.press('Backspace');
const backToMonth = (await focusedLabel()) === 'Birth month';

// A whole pasted date fills all three.
await page.evaluate(() => {
  const month = [...document.querySelectorAll('#bud-leaf-payouts input')].find((el) => el.getAttribute('aria-label') === 'Birth month');
  const data = new DataTransfer();
  data.setData('text', '07/04/1976');
  month.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
});
const pasted = await values();
console.log('pasted 07/04/1976:', JSON.stringify(pasted));

const pass = afterMonth === 'Birth day' && afterDay === 'Birth year' && typed.join('|') === '01|31|1988'
  && threeMovesOn && oneWaits && backToMonth && pasted.join('|') === '07|04|1976' && errors.length === 0;
await finish(browser, { pass, label: '#5164 B: date of birth boxes move on by themselves, back on Backspace, and take a pasted date', errors });
