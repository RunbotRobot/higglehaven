// #5228 (leaf 5): Sell's Payouts leaf lets a seller whose payout account exists change only its bank account: two fields, one sentence
// saying nothing else changes, the page's own check of the two numbers, the server's refusal shown as it is, and on success the leaf
// redrawn with one line saying the change was made. The account reads and the change itself are answered here; the route and what it
// sends Stripe are held by worker/stripe-connect.test.js, and Stripe's own answer by e2e/seller-payout-resubmit-real-stripe.test.mjs.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payout Bank Only Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

const account = { configured: true, connected: true, status: 'complete', requirementsCurrentlyDue: [], stripeStepRequirements: [] };
await page.route('**/api/sellers/me/stripe-account*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) }));
await page.route('**/api/sellers/me/payouts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null }) }));
const REFUSED = 'Stripe could not accept that bank account. Check the routing number and the account number and try again.';
const posted = [];
let refuseNext = true;
await page.route('**/api/sellers/me/stripe-account/bank', async (route) => {
  posted.push(JSON.parse(route.request().postData() || '{}'));
  if (refuseNext) { refuseNext = false; await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: REFUSED }) }); return; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) });
});

const leaf = '#bud-leaf-payouts';
const buttons = () => page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} button`)).filter((b) => !b.hidden && b.offsetParent).map((b) => b.textContent.trim()), leaf);
const note = () => page.evaluate((sel) => document.querySelector(`${sel} .payout-bank-only .payout-note`)?.textContent.trim() ?? '', leaf);

await openPayoutsLeaf(page);
await page.waitForFunction((sel) => Array.from(document.querySelectorAll(`${sel} button`)).some((b) => b.textContent.trim() === 'Change bank account' && !b.hidden), leaf, { timeout: 30000 });
const before = await buttons();
console.log('a complete account offers both (should include both):', before);
const offered = before.includes('Change bank account') && before.includes('Change payout details');

await page.locator(`${leaf} button`, { hasText: 'Change bank account' }).click();
await page.waitForSelector(`${leaf} .payout-bank-only:not([hidden])`, { timeout: 8000 });
const open = await page.evaluate((sel) => {
  const form = document.querySelector(`${sel} .payout-bank-only`);
  return { text: form.textContent, inputs: form.querySelectorAll('input').length, labels: Array.from(form.querySelectorAll('.payout-label')).map((l) => l.textContent) };
}, leaf);
const whileOpen = await buttons();
console.log('the form (two fields, one sentence):', JSON.stringify(open.labels), open.inputs, '; buttons while it is open:', whileOpen);
const formOk = open.inputs === 2 && open.labels.join() === 'Routing number,Account number'
  && open.text.includes('Only the bank account changes. Your other details stay as they are.')
  && !whileOpen.includes('Change payout details') && whileOpen.includes('Save bank account') && whileOpen.includes('Cancel');

// The page's own check, on the field that is wrong, before anything is sent.
await page.locator(`${leaf} .payout-bank-only button[type="submit"]`).click();
const blank = await note();
const inputs = page.locator(`${leaf} .payout-bank-only input`);
await inputs.nth(0).fill('110 000 000');
await inputs.nth(1).fill('12');
await page.locator(`${leaf} .payout-bank-only button[type="submit"]`).click();
const short = await note();
console.log('blank:', blank, '; short account number:', short, '; sent so far (should be 0):', posted.length);
const checkedOk = blank === 'The routing number is nine digits.' && short === 'The account number is 4 to 17 digits.' && posted.length === 0;

// The server's refusal is shown as it is, and what was typed stays.
await inputs.nth(1).fill('000111111116');
await page.locator(`${leaf} .payout-bank-only button[type="submit"]`).click();
await page.waitForFunction((sel) => /could not accept that bank account/.test(document.querySelector(`${sel} .payout-bank-only .payout-note`)?.textContent || ''), leaf, { timeout: 10000 });
const refusedNote = await note();
const kept = await inputs.nth(1).inputValue();
console.log('refused:', refusedNote, '; the account number is still there (should be true):', kept === '000111111116');
const refusedOk = refusedNote === REFUSED && kept === '000111111116';

// Then it goes through: only the bank account was sent, and the leaf says so once.
await page.locator(`${leaf} .payout-bank-only button[type="submit"]`).click();
await page.waitForFunction((sel) => /Your bank account was changed\./.test(document.querySelector(sel)?.textContent || ''), leaf, { timeout: 15000 });
const after = await buttons();
console.log('sent:', JSON.stringify(posted.at(-1)), '; buttons after:', after);
const sent = posted.at(-1);
const savedOk = posted.length === 2 && JSON.stringify(Object.keys(sent)) === '["externalAccount"]'
  && sent.externalAccount.routingNumber === '110 000 000' && sent.externalAccount.accountNumber === '000111111116'
  && after.includes('Change bank account') && after.includes('Change payout details') && !after.includes('Save bank account');

// Cancel puts the two buttons back and sends nothing.
await page.locator(`${leaf} button`, { hasText: 'Change bank account' }).click();
await page.waitForSelector(`${leaf} .payout-bank-only:not([hidden])`, { timeout: 8000 });
await page.locator(`${leaf} .payout-bank-only button`, { hasText: 'Cancel' }).click();
const cancelled = await buttons();
console.log('after Cancel:', cancelled, '; sent in all (should be 2):', posted.length);
const cancelOk = cancelled.includes('Change bank account') && cancelled.includes('Change payout details') && !cancelled.includes('Save bank account') && posted.length === 2;

await finish(browser, {
  pass: offered && formOk && checkedOk && refusedOk && savedOk && cancelOk && errors.filter((e) => !/status of 400/.test(e)).length === 0,
  label: '#5228: a seller changes only the payout bank account from the Payouts leaf',
  errors: errors.filter((e) => !/status of 400/.test(e)),
});
