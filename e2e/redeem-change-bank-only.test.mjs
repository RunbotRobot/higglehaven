// #5228 (leaf 5; parity with e2e/payout-change-bank-only.test.mjs): Build's "Redeem higgles" field lets a builder whose payout
// account exists change only its bank account. The redeem read and the change are answered here (no Stripe in this environment);
// the route itself is held by worker/stripe-connect.test.js.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Redeem Bank Only Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

const status = { configured: true, connected: true, status: 'complete', requirementsCurrentlyDue: [], availableCents: 0, updatedAt: new Date().toISOString() };
await page.route('**/api/builders/me/redeem', async (route) => {
  if (route.request().method() !== 'GET') { await route.continue(); return; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(status) });
});
const REFUSED = 'Stripe could not accept that bank account. Check the routing number and the account number and try again.';
const posted = [];
let refuseNext = true;
await page.route('**/api/builders/me/stripe-account/bank', async (route) => {
  posted.push(JSON.parse(route.request().postData() || '{}'));
  if (refuseNext) { refuseNext = false; await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: REFUSED }) }); return; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: true, status: 'complete', requirementsCurrentlyDue: [] }) });
});

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="build"]');
await page.waitForFunction(() => [...document.querySelectorAll('.settings-field')].some((f) => f.textContent.includes('Redeem higgles')), null, { timeout: 60000 });
await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));

const openBtn = page.getByRole('button', { name: 'Change bank account' });
await openBtn.waitFor({ timeout: 15000 });
const form = page.locator('.stripe-bank-only-form');
console.log('closed until asked for (should be true):', await form.isHidden());
const closedFirst = await form.isHidden();
await openBtn.click();
await form.waitFor({ state: 'visible', timeout: 8000 });
const labels = await form.locator('label').evaluateAll((all) => all.map((l) => l.textContent));
const why = (await form.textContent()).includes('Only the bank account changes. Your other details stay as they are.');
console.log('the form:', JSON.stringify(labels), '; says nothing else changes (should be true):', why, '; its opener is put away (should be true):', await openBtn.isHidden());
const formOk = labels.join() === 'Routing number,Account number' && why && await openBtn.isHidden();

const note = () => form.locator('[role="status"]').textContent();
const routing = form.locator('label', { hasText: 'Routing number' }).locator('input');
const number = form.locator('label', { hasText: 'Account number' }).locator('input');
await form.getByRole('button', { name: 'Save bank account' }).click();
const blank = await note();
await routing.fill('110000000');
await number.fill('12');
await form.getByRole('button', { name: 'Save bank account' }).click();
const short = await note();
console.log('blank:', blank, '; short account number:', short, '; sent so far (should be 0):', posted.length);
const checkedOk = blank === 'The routing number is nine digits.' && short === 'The account number is 4 to 17 digits.' && posted.length === 0;

await number.fill('000111111116');
await form.getByRole('button', { name: 'Save bank account' }).click();
await page.waitForFunction(() => /could not accept that bank account/.test(document.querySelector('.stripe-bank-only-form [role="status"]')?.textContent || ''), null, { timeout: 10000 });
const refusedOk = (await note()) === REFUSED && (await number.inputValue()) === '000111111116';
console.log('the refusal is shown as the server says it, and what was typed stays (should be true):', refusedOk);

await form.getByRole('button', { name: 'Save bank account' }).click();
await page.waitForFunction(() => [...document.querySelectorAll('.settings-field')].some((f) => /Your bank account was changed\./.test(f.textContent)), null, { timeout: 15000 });
const sent = posted.at(-1);
const savedOk = posted.length === 2 && JSON.stringify(Object.keys(sent)) === '["externalAccount"]' && sent.externalAccount.routingNumber === '110000000'
  && sent.externalAccount.accountNumber === '000111111116' && await form.isHidden() && await openBtn.isVisible();
console.log('sent:', JSON.stringify(sent), '; the form is put away and its opener is back (should be true):', savedOk);

await openBtn.click();
await form.getByRole('button', { name: 'Cancel' }).click();
const cancelOk = await form.isHidden() && await openBtn.isVisible() && posted.length === 2;
console.log('Cancel puts it away and sends nothing (should be true):', cancelOk);

const realErrors = errors.filter((e) => !/status of 400/.test(e));
await finish(browser, {
  pass: closedFirst && formOk && checkedOk && refusedOk && savedOk && cancelOk && realErrors.length === 0,
  label: '#5228: a builder changes only the payout bank account from Redeem higgles',
  errors: realErrors,
});
