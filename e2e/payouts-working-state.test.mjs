// #5233 leaf 3 (owner, 2026-12-10): the payout set-up takes about twenty seconds. From the first second of the submit the form is locked, the
// breathing flower and one plain line say it is working, and what was typed is kept; a failure puts the form back as it was, with the reason.
// The one request is held here and then refused, so the working state can be read mid-flight.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payouts Working Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

let release;
const gate = new Promise((resolve) => { release = resolve; });
await page.route('**/api/sellers/me/stripe-account*', async (route) => {
  if (route.request().method() === 'GET') {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: false, status: 'not_started', requirementsDue: [] }) });
    return;
  }
  await gate;
  await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Payouts are not available right now.' }) });
});
await page.route('**/api/sellers/me/payouts', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null }) });
});

await openPayoutsLeaf(page);
await page.waitForSelector('#bud-leaf-payouts .payout-open', { timeout: 30000 });
await page.locator('#bud-leaf-payouts .payout-open').click();
const leaf = page.locator('#bud-leaf-payouts');
await leaf.locator('.payout-form').waitFor({ state: 'visible', timeout: 5000 });
const field = (label) => leaf.locator('label', { hasText: label }).locator('input').first();
for (const [label, value] of [['First name', 'Test'], ['Last name', 'Person'], ['Month', '5'], ['Day', '17'], ['Year', '1990'], ['SSN (last 4 digits)', '1234'], ['Phone number', '2025550100']]) {
  await field(label).fill(value);
}
await leaf.locator('button', { hasText: 'Next' }).click();
for (const [label, value] of [['Street address', '1 Test Street'], ['City', 'Portland'], ['State', 'OR'], ['ZIP code', '97201'], ['Bank routing number', '110000000'], ['Bank account number', '000123456789']]) {
  await field(label).fill(value);
}

await leaf.locator('button', { hasText: 'Set up payout account' }).click();
const working = leaf.locator('.working-state');
await working.waitFor({ state: 'visible', timeout: 5000 });
const line = (await working.innerText()).trim();
const flowerShown = await working.locator('svg .loading-petal').count() === 5;
const locked = await field('Street address').isDisabled() && await leaf.locator('button', { hasText: 'Set up payout account' }).isDisabled();
const status = await working.getAttribute('role');
console.log({ line, flowerShown, locked, status });

release();
await working.waitFor({ state: 'detached', timeout: 10000 });
await page.waitForFunction(() => /not available right now/.test(document.querySelector('#bud-leaf-payouts .payout-form [role="status"].error, #bud-leaf-payouts .payout-form .error')?.textContent || ''), null, { timeout: 5000 });
const unlocked = !(await field('Street address').isDisabled()) && !(await leaf.locator('button', { hasText: 'Set up payout account' }).isDisabled());
const kept = (await field('Street address').inputValue()) === '1 Test Street' && (await field('City').inputValue()) === 'Portland';
console.log({ unlocked, kept });

const pass = line === 'Setting up your payout account. This can take up to half a minute.' && flowerShown && locked && status === 'status' && unlocked && kept
  && errors.filter((m) => !/status of 400/.test(m)).length === 0;
await finish(browser, { pass, label: '#5233: the payout set-up shows it is working, locks the form, and a failure unlocks it with everything typed kept', errors: errors.filter((m) => !/status of 400/.test(m)) });
