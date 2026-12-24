// #5228 (leaf 4): Sell's Payouts leaf lets a business seller correct only the legal name and the EIN when Stripe still needs one of
// them: two fields, one sentence, the page's own check, the server's refusal shown as it is, and on success the leaf redrawn with one
// line saying they were sent. What Stripe needs is said in the form's own labels, never Stripe's requirement names, and a flagged
// account keeps "Continue with Stripe" beside the short form. The account reads and the change are answered here; the route and what
// it sends Stripe are held by worker/stripe-connect.test.js, and Stripe's own answer by e2e/seller-company-flagged-real-stripe.test.mjs.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payout Business Fix Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

const EIN_LINE = 'Stripe could not match the tax number (EIN) to IRS records for this business name.';
// First: the EIN is simply due. After the change: Stripe has flagged it and also wants something only it collects.
const due = { configured: true, connected: true, status: 'requirements_due', requirementsCurrentlyDue: ['company.tax_id'], stripeStepRequirements: [], requirementProblems: [] };
const flagged = {
  configured: true, connected: true, status: 'action_needed', requirementsCurrentlyDue: ['company.tax_id', 'person_abc.id_number'],
  stripeStepRequirements: ['person_abc.id_number'], requirementProblems: [EIN_LINE],
};
let account = due;
await page.route('**/api/sellers/me/stripe-account*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) }));
await page.route('**/api/sellers/me/payouts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null }) }));
const REFUSED = 'Stripe could not accept that change. Check the legal name and the EIN and try again, or continue with Stripe.';
const posted = [];
let refuseNext = true;
await page.route('**/api/sellers/me/stripe-account/business', async (route) => {
  posted.push(JSON.parse(route.request().postData() || '{}'));
  if (refuseNext) { refuseNext = false; await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: REFUSED }) }); return; }
  account = flagged;
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) });
});

const leaf = '#bud-leaf-payouts';
const SHORT = 'Correct business name or EIN';
const buttons = () => page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} button`)).filter((b) => !b.hidden && b.offsetParent).map((b) => b.textContent.trim()), leaf);
const note = () => page.evaluate((sel) => document.querySelector(`${sel} .payout-business-only .payout-note`)?.textContent.trim() ?? '', leaf);
const leafText = () => page.evaluate((sel) => document.querySelector(sel)?.textContent ?? '', leaf);

await openPayoutsLeaf(page);
await page.waitForFunction(([sel, label]) => Array.from(document.querySelectorAll(`${sel} button`)).some((b) => b.textContent.trim() === label && !b.hidden), [leaf, SHORT], { timeout: 30000 });
const before = await buttons();
const beforeText = await leafText();
console.log('with the EIN due, the buttons (the short form first, the whole form after it):', before);
console.log('the status line names it by the form\'s label (should be true):', beforeText.includes('Stripe needs more information: EIN (tax number).'), '; a requirement name on the page (should be false):', /company\.tax_id/.test(beforeText));
const offered = before.includes(SHORT) && before.includes('Change payout details') && before.indexOf(SHORT) < before.indexOf('Change payout details')
  && !before.includes('Continue with Stripe') && !before.includes('Continue setup')
  && beforeText.includes('Stripe needs more information: EIN (tax number).') && !/company\.tax_id/.test(beforeText);

await page.locator(`${leaf} button`, { hasText: SHORT }).click();
await page.waitForSelector(`${leaf} .payout-business-only:not([hidden])`, { timeout: 8000 });
const open = await page.evaluate((sel) => {
  const form = document.querySelector(`${sel} .payout-business-only`);
  return { text: form.textContent, inputs: form.querySelectorAll('input').length, labels: Array.from(form.querySelectorAll('.payout-label')).map((l) => l.textContent) };
}, leaf);
const whileOpen = await buttons();
console.log('the form (two fields, one sentence):', JSON.stringify(open.labels), open.inputs, '; buttons while it is open:', whileOpen);
const formOk = open.inputs === 2 && open.labels.join() === 'Legal name,EIN (tax number)'
  && open.text.includes('Only the business name and EIN change. Type the name exactly as it reads on the IRS letter that gave the EIN.')
  && !whileOpen.includes('Change payout details') && !whileOpen.includes('Change bank account') && whileOpen.includes('Save name and EIN') && whileOpen.includes('Cancel');

// The page's own check, on the field that is wrong, before anything is sent.
const submit = page.locator(`${leaf} .payout-business-only button[type="submit"]`);
await submit.click();
const blank = await note();
const inputs = page.locator(`${leaf} .payout-business-only input`);
await inputs.nth(0).fill('Example Works LLC');
await inputs.nth(1).fill('12345');
await submit.click();
const short = await note();
console.log('blank:', blank, '; short EIN:', short, '; sent so far (should be 0):', posted.length);
const checkedOk = blank === 'The legal name is needed.' && short === 'The EIN is nine digits.' && posted.length === 0;

// The server's refusal is shown as it is, and what was typed stays.
await inputs.nth(1).fill('12-3456789');
await submit.click();
await page.waitForFunction((sel) => /could not accept that change/.test(document.querySelector(`${sel} .payout-business-only .payout-note`)?.textContent || ''), leaf, { timeout: 10000 });
const refusedNote = await note();
const kept = await inputs.nth(0).inputValue();
console.log('refused:', refusedNote, '; the name is still there (should be true):', kept === 'Example Works LLC');
const refusedOk = refusedNote === REFUSED && kept === 'Example Works LLC';

// Then it goes through: only the name and the EIN were sent, and the leaf says so once. Stripe now flags the account, so the plain
// line is read, Stripe's own step is offered, and the short form is still there for another try.
await submit.click();
await page.waitForFunction((sel) => /The business name and EIN were sent to Stripe\./.test(document.querySelector(sel)?.textContent || ''), leaf, { timeout: 15000 });
const after = await buttons();
const afterText = await leafText();
const sent = posted.at(-1);
console.log('sent:', JSON.stringify(Object.keys(sent)), JSON.stringify(Object.keys(sent.company || {})), '; buttons after:', after);
console.log('the flagged account reads Stripe\'s reason in plain words (should be true):', afterText.includes(EIN_LINE), '; a requirement name on the page (should be false):', /company\.tax_id|person_abc/.test(afterText));
const savedOk = posted.length === 2 && JSON.stringify(Object.keys(sent)) === '["company"]' && JSON.stringify(Object.keys(sent.company)) === '["legalName","taxId"]'
  && sent.company.legalName === 'Example Works LLC' && sent.company.taxId === '12-3456789'
  && after.includes('Continue with Stripe') && after.includes(SHORT) && after.includes('Change payout details') && after.includes('Change bank account') && !after.includes('Save name and EIN')
  && afterText.includes(EIN_LINE) && !/company\.tax_id|person_abc/.test(afterText);

// Cancel puts the buttons back and sends nothing.
await page.locator(`${leaf} button`, { hasText: SHORT }).click();
await page.waitForSelector(`${leaf} .payout-business-only:not([hidden])`, { timeout: 8000 });
await page.locator(`${leaf} .payout-business-only button`, { hasText: 'Cancel' }).click();
const cancelled = await buttons();
console.log('after Cancel:', cancelled, '; sent in all (should be 2):', posted.length);
const cancelOk = cancelled.includes(SHORT) && cancelled.includes('Change payout details') && cancelled.includes('Change bank account') && !cancelled.includes('Save name and EIN') && posted.length === 2;

await finish(browser, {
  pass: offered && formOk && checkedOk && refusedOk && savedOk && cancelOk && errors.filter((e) => !/status of 400/.test(e)).length === 0,
  label: '#5228: a business seller corrects only the legal name and the EIN from the Payouts leaf',
  errors: errors.filter((e) => !/status of 400/.test(e)),
});
